(function () {
    'use strict';

    /* ---------- حماية الصفحة للمطاعم فقط ---------- */
    let currentUser = null;
    try { currentUser = JSON.parse(localStorage.getItem('user') || 'null'); } catch (_) { /* تجاهل */ }
    const token = localStorage.getItem('token');
    if (!token || !currentUser || currentUser.role !== 'restaurant') {
        alert('هذه الصفحة مخصصة لحسابات المطاعم فقط.');
        window.location.href = 'login.html';
        return;
    }

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const pad = (n) => String(n).padStart(2, '0');
    const SOON_MS = 2 * 60 * 60 * 1000;
    const OFFER_TYPES = { discounted: 'مخفّض', surprise_bag: 'صندوق مفاجأة', free: 'مجاني', donation: 'تبرع خيري' };
    const TYPE_HINTS = {
        discounted: 'يُباع بسعر مخفّض لزبائن المنصة بدل أن يُهدر.',
        surprise_bag: 'صندوق مفاجأة بسعر رمزي، يُحدَّد محتواه عند التجهيز.',
        free: 'يُقدَّم مجاناً لأي مستخدم يحجزه.',
        donation: 'يظهر للجمعيات الموثّقة لحجزه. لتخصيصه لجمعية بعينها استخدم شاشة التنبؤ.',
    };
    const STATUS_TEXT = { active: 'فعّال', soon: 'ينتهي قريباً', expired: 'منتهي' };

    // رقم المزود/المطعم بنفس أولوية forecast.js
    const providerId = Number(currentUser.provider_id ?? currentUser.restaurant_id ?? currentUser.user_id ?? currentUser.id) || null;
    $('restaurantWelcome').textContent = `مرحباً، ${currentUser.full_name || ''}`;

    let allMeals = [];
    let statusFilter = 'all';

    /* ---------- أدوات ---------- */
    const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const selectedType = () => document.querySelector('input[name="offer_type"]:checked').value;
    const originalPriceInput = $('original_price');
    const discountedPriceInput = $('discounted_price');

    function mealStatus(m) {
        const left = new Date(m.pickup_deadline) - Date.now();
        return left <= 0 ? 'expired' : left <= SOON_MS ? 'soon' : 'active';
    }

    function showAlert(message, type = 'success') {
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.textContent = message;
        $('toasts').appendChild(el);
        setTimeout(() => el.remove(), 4500);
    }

    function setBusy(btn, busy, html) {
        btn.disabled = busy;
        btn.innerHTML = busy ? '<span class="spinner"></span> جارٍ التنفيذ...' : html;
    }

    function confirmBox(text) {
        return new Promise((resolve) => {
            const dlg = $('confirmDialog');
            $('confirmText').textContent = text;
            const done = (v) => { dlg.close(); resolve(v); };
            $('confirmYes').onclick = () => done(true);
            $('confirmNo').onclick = () => done(false);
            dlg.addEventListener('cancel', () => resolve(false), { once: true });
            dlg.showModal();
        });
    }

    /* ---------- التنقل إلى شاشة التنبؤ ---------- */
    function openForecastForRestaurant(restaurantId) {
        if (restaurantId) localStorage.setItem('restaurant_id', String(restaurantId));
        window.location.href = 'forecast.html';
    }

    document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-action]');
        if (!el) return;
        const a = el.dataset.action;
        if (a === 'open-forecast') { e.preventDefault(); openForecastForRestaurant(providerId); }
        else if (a === 'goto') {
            const t = $(el.dataset.target);
            t.scrollIntoView({ behavior: 'smooth', block: 'center' });
            setTimeout(() => t.querySelector?.('input') ? t.querySelector('input').focus() : t.focus(), 350);
        }
    });

    /* ---------- ملخص التنبؤ ---------- */
    function dayKey(v) {
        const s = String(v ?? '');
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        const d = new Date(s);
        return Number.isNaN(d.getTime()) ? s.slice(0, 10) : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    async function loadForecastSummary() {
        const body = $('fwBody');
        if (!providerId) { body.innerHTML = '<p class="hint">تعذر تحديد رقم المطعم لعرض التنبؤ.</p>'; return; }
        try {
            const res = await apiRequest(`/forecast/${providerId}`);
            const rows = Array.isArray(res?.forecasts) ? res.forecasts : [];
            if (!rows.length) {
                body.innerHTML = '<p class="hint">لا توجد توقعات محفوظة بعد. ولّد أول توقع من شاشة التنبؤ ليظهر هنا ملخص الطلب والفائض.</p>';
                $('fwDate').hidden = true;
                return;
            }
            const latest = rows.map((r) => dayKey(r.target_date)).sort().pop();
            const byMeal = new Map();
            rows.filter((r) => dayKey(r.target_date) === latest).forEach((r) => { if (!byMeal.has(r.meal_key)) byMeal.set(r.meal_key, r); });
            const day = [...byMeal.values()];

            const orders = day.reduce((a, r) => a + Number(r.predicted_orders || 0), 0);
            const surplus = day.reduce((a, r) => a + Number(r.expected_surplus_qty || 0), 0);
            const withSurplus = day.filter((r) => Number(r.expected_surplus_qty || 0) > 0).sort((a, b) => b.expected_surplus_qty - a.expected_surplus_qty);

            const today = `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}-${pad(new Date().getDate())}`;
            const dateTag = $('fwDate');
            dateTag.hidden = false;
            dateTag.className = `tag ${latest < today ? 'amber' : 'gray'}`;
            dateTag.textContent = latest < today ? `آخر توقع محفوظ: ${latest}` : `توقع ${latest}`;

            body.innerHTML = `
                <div class="fw-grid">
                    <div class="fw-item"><span>الطلبات المتوقعة</span><b>${fmt(orders)}</b></div>
                    <div class="fw-item surplus"><span>الفائض المتوقع</span><b>${fmt(surplus)}</b></div>
                    <div class="fw-item"><span>وجبات لها فائض</span><b>${fmt(withSurplus.length)}</b></div>
                </div>
                ${withSurplus.length ? `<div class="fw-actions" style="margin-top:12px">
                    <div class="fw-top"><span class="hint">الأعلى فائضاً:</span>
                        ${withSurplus.slice(0, 3).map((r) => `<span class="tag amber">${esc(r.meal_key)} · ${fmt(r.expected_surplus_qty)}</span>`).join('')}</div>
                    <button type="button" class="btn btn-primary" data-action="open-forecast"><i class="bi bi-recycle"></i> حوّل الفائض إلى عرض</button>
                </div>` : '<p class="hint" style="margin-top:10px">لا فائض متوقع في هذا التوقع. ممتاز!</p>'}`;
        } catch (_) {
            body.innerHTML = '<p class="hint">تعذر تحميل ملخص التنبؤ حالياً. <button type="button" class="btn btn-ghost" id="fwRetry">إعادة المحاولة</button></p>';
            $('fwRetry').addEventListener('click', loadForecastSummary);
        }
    }

    /* ---------- النموذج ---------- */
    function setDefaultTimes() {
        const now = new Date();
        $('prepared_at').value = toLocalInput(now);
        $('pickup_deadline').value = '';
        $('pickup_deadline').min = toLocalInput(now);
    }

    function updateDiscountBadge() {
        const o = Number(originalPriceInput.value), d = Number(discountedPriceInput.value);
        const badge = $('discountBadge');
        const ok = o > 0 && d >= 0 && d < o;
        badge.hidden = !ok;
        if (ok) badge.textContent = `خصم ${Math.round((1 - d / o) * 100)}% (توفير ${fmt(o - d)} د.أ للزبون)`;
    }

    function updatePreview() {
        const type = selectedType();
        const free = type === 'free' || type === 'donation';
        const o = Number(originalPriceInput.value), d = Number(discountedPriceInput.value);
        const dl = $('pickup_deadline').value;
        const price = free ? 'مجاناً' : d > 0 ? `${fmt(d)} د.أ` : '—';
        const old = !free && o > d && d >= 0 ? `<s>${fmt(o)} د.أ</s>` : '';
        $('preview').innerHTML = `
            <div class="row"><b>${esc($('title').value.trim() || 'اسم الوجبة')}</b><span class="tag">${OFFER_TYPES[type]}</span></div>
            <div class="row"><span class="price">${price} ${old}</span><span class="hint">الكمية: ${fmt($('quantity_available').value)}</span></div>
            <span class="hint"><i class="bi bi-clock"></i> ${dl ? `آخر استلام: ${esc(new Date(dl).toLocaleString('ar-JO', { dateStyle: 'short', timeStyle: 'short' }))}` : 'لم يُحدَّد موعد الاستلام بعد'}</span>`;
    }

    function updateTypeUI() {
        const type = selectedType();
        const free = type === 'free' || type === 'donation';
        $('priceRow').hidden = free;
        if (free) { originalPriceInput.value = 0; discountedPriceInput.value = 0; }
        $('typeHint').textContent = TYPE_HINTS[type];
        updateDiscountBadge();
        updatePreview();
    }

    document.querySelectorAll('input[name="offer_type"]').forEach((r) => r.addEventListener('change', updateTypeUI));
    ['title', 'quantity_available', 'original_price', 'discounted_price', 'pickup_deadline'].forEach((id) =>
        $(id).addEventListener('input', () => { $(id).classList.remove('invalid'); updateDiscountBadge(); updatePreview(); }));

    $('qtyMinus').addEventListener('click', () => { const q = $('quantity_available'); q.value = Math.max(1, Number(q.value) - 1); updatePreview(); });
    $('qtyPlus').addEventListener('click', () => { const q = $('quantity_available'); q.value = Number(q.value) + 1; updatePreview(); });

    document.querySelectorAll('[data-hours]').forEach((btn) => btn.addEventListener('click', () => {
        let d;
        if (btn.dataset.hours === 'eod') { d = new Date(); d.setHours(23, 0, 0, 0); }
        else { d = new Date(Date.now() + Number(btn.dataset.hours) * 3600000); }
        $('pickup_deadline').value = toLocalInput(d);
        $('pickup_deadline').classList.remove('invalid');
        updatePreview();
    }));
    document.querySelectorAll('[data-storage]').forEach((btn) =>
        btn.addEventListener('click', () => { $('storage_method').value = btn.dataset.storage; $('storage_method').classList.remove('invalid'); }));

    const collectAllergens = () => {
        const list = [...document.querySelectorAll('#allergenChips input:checked')].map((i) => i.value);
        return list.length ? list.join('، ') : 'لا يوجد';
    };

    function validateForm() {
        const o = Number(originalPriceInput.value), d = Number(discountedPriceInput.value);
        if (!$('title').value.trim()) return ['اكتب اسم الوجبة.', $('title')];
        if (!(Number($('quantity_available').value) >= 1)) return ['الكمية يجب أن تكون 1 أو أكثر.', $('quantity_available')];
        if (!$('pickup_deadline').value) return ['حدد آخر موعد للاستلام.', $('pickup_deadline')];
        if (!$('storage_method').value.trim()) return ['حدد طريقة التخزين.', $('storage_method')];
        if (new Date($('pickup_deadline').value) <= new Date($('prepared_at').value)) return ['موعد الاستلام يجب أن يكون بعد وقت التحضير.', $('pickup_deadline')];
        if (new Date($('pickup_deadline').value) <= new Date()) return ['موعد الاستلام يجب أن يكون في المستقبل.', $('pickup_deadline')];
        if (selectedType() === 'discounted' && !(o > 0 && d > 0)) return ['أدخل السعر الأصلي والسعر بعد الخصم.', originalPriceInput];
        if (['discounted', 'surprise_bag'].includes(selectedType()) && o > 0 && d >= o) return ['السعر بعد الخصم يجب أن يكون أقل من السعر الأصلي.', discountedPriceInput];
        return null;
    }

    function setFormError(msg, el) {
        $('formError').hidden = !msg;
        $('formError').textContent = msg || '';
        document.querySelectorAll('#addMealForm .invalid').forEach((x) => x.classList.remove('invalid'));
        if (el) { el.classList.add('invalid'); el.focus(); }
    }

    $('addMealForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const problem = validateForm();
        if (problem) return setFormError(problem[0], problem[1]);
        setFormError('');

        const btn = $('submitBtn');
        const label = btn.innerHTML;
        setBusy(btn, true);

        const payload = {
            title: $('title').value.trim(),
            description: $('description').value.trim(),
            offer_type: selectedType(),
            quantity_available: Number($('quantity_available').value),
            original_price: Number(originalPriceInput.value),
            discounted_price: Number(discountedPriceInput.value),
            prepared_at: $('prepared_at').value,
            pickup_deadline: $('pickup_deadline').value,
            storage_method: $('storage_method').value.trim(),
            allergens: collectAllergens(),
        };

        try {
            const data = await apiRequest('/meals', 'POST', payload);
            if (data?.error) { setFormError(data.error); }
            else {
                showAlert(data?.message || 'تم نشر العرض');
                $('addMealForm').reset();
                setDefaultTimes();
                updateTypeUI();
                loadMyMeals();
            }
        } catch (_) {
            setFormError('تعذر الاتصال بالخادم. حاول مرة أخرى.');
        }
        setBusy(btn, false, label);
    });

    /* ---------- العروض ---------- */
    function updateStats() {
        const live = allMeals.filter((m) => mealStatus(m) !== 'expired');
        $('statActive').textContent = fmt(live.length);
        $('statQty').textContent = fmt(live.reduce((s, m) => s + Number(m.quantity_available || 0), 0));
        $('statSoon').textContent = fmt(allMeals.filter((m) => mealStatus(m) === 'soon').length);
    }

    function renderMeals() {
        const q = $('searchInput').value.trim().toLowerCase();
        const list = allMeals
            .filter((m) => (statusFilter === 'all' || mealStatus(m) === statusFilter) && (!q || String(m.title).toLowerCase().includes(q)))
            .sort((a, b) => {
                const ea = mealStatus(a) === 'expired', eb = mealStatus(b) === 'expired';
                return ea !== eb ? ea - eb : ea ? new Date(b.pickup_deadline) - new Date(a.pickup_deadline) : new Date(a.pickup_deadline) - new Date(b.pickup_deadline);
            });

        if (!list.length) {
            const none = allMeals.length === 0;
            $('myMealsTable').innerHTML = `<tr><td colspan="6" class="empty-cell"><i class="bi ${none ? 'bi-basket' : 'bi-search'}"></i>
                ${none ? 'لم تنشر أي عرض بعد. املأ النموذج لنشر أول عرض.' : 'لا توجد عروض مطابقة.'}</td></tr>`;
            return;
        }

        $('myMealsTable').innerHTML = list.map((m) => {
            const st = mealStatus(m);
            const price = Number(m.discounted_price) > 0 ? `${fmt(m.discounted_price)} د.أ` : 'مجاناً';
            return `<tr class="${st === 'expired' ? 'row-expired' : ''}">
                <td data-label="الوجبة"><div><strong>${esc(m.title)}</strong><span class="sub">${esc(OFFER_TYPES[m.offer_type] || m.offer_type)} · ${esc(m.storage_method)}</span></div></td>
                <td data-label="الحالة"><span class="status status-${st}">${STATUS_TEXT[st]}</span></td>
                <td data-label="الكمية"><strong>${fmt(m.quantity_available)}</strong></td>
                <td data-label="السعر">${price}</td>
                <td data-label="آخر استلام"><small>${esc(new Date(m.pickup_deadline).toLocaleString('ar-JO', { dateStyle: 'short', timeStyle: 'short' }))}</small></td>
                <td class="actions" style="white-space:nowrap">
                    <button class="btn btn-ghost btn-icon repost-btn" data-id="${esc(m.meal_id)}" title="نشر نسخة جديدة" aria-label="نشر نسخة جديدة"><i class="bi bi-arrow-repeat"></i></button>
                    <button class="btn btn-ghost btn-icon delete-btn" data-id="${esc(m.meal_id)}" title="حذف" aria-label="حذف" style="color:var(--red)"><i class="bi bi-trash"></i></button>
                </td></tr>`;
        }).join('');
    }

    $('myMealsTable').addEventListener('click', (e) => {
        const del = e.target.closest('.delete-btn');
        const rep = e.target.closest('.repost-btn');
        if (del) deleteMeal(del.dataset.id);
        if (rep) repostMeal(rep.dataset.id);
    });

    function repostMeal(id) {
        const m = allMeals.find((x) => String(x.meal_id) === String(id));
        if (!m) return;
        $('title').value = m.title;
        $('description').value = m.description || '';
        const radio = document.querySelector(`input[name="offer_type"][value="${m.offer_type}"]`);
        if (radio) radio.checked = true;
        $('quantity_available').value = m.quantity_available || 1;
        originalPriceInput.value = m.original_price || 0;
        discountedPriceInput.value = m.discounted_price || 0;
        $('storage_method').value = m.storage_method || '';
        document.querySelectorAll('#allergenChips input').forEach((i) => { i.checked = String(m.allergens || '').includes(i.value); });
        setDefaultTimes();
        updateTypeUI();
        $('addMealForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
        showAlert('تم نسخ بيانات العرض. حدد موعد الاستلام ثم انشر.');
    }

    async function loadMyMeals() {
        try {
            const meals = await apiRequest('/meals/my-meals');
            allMeals = Array.isArray(meals) ? meals : [];
            if (!Array.isArray(meals) && meals?.error) showAlert(meals.error, 'danger');
        } catch (_) {
            allMeals = [];
            showAlert('تعذر تحميل العروض.', 'danger');
        }
        updateStats();
        renderMeals();
    }

    async function deleteMeal(mealId) {
        if (!(await confirmBox('هل أنت متأكد من حذف هذا العرض؟'))) return;
        try {
            const data = await apiRequest(`/meals/${mealId}`, 'DELETE');
            if (data?.error) showAlert(data.error, 'danger');
            else { showAlert(data?.message || 'تم حذف العرض'); loadMyMeals(); }
        } catch (_) { showAlert('تعذر حذف العرض.', 'danger'); }
    }

    $('statusFilter').addEventListener('click', (e) => {
        const b = e.target.closest('[data-f]');
        if (!b) return;
        statusFilter = b.dataset.f;
        document.querySelectorAll('#statusFilter .seg').forEach((x) => x.classList.toggle('active', x === b));
        renderMeals();
    });
    $('searchInput').addEventListener('input', renderMeals);
    $('refreshBtn').addEventListener('click', () => { loadMyMeals(); loadForecastSummary(); });
    $('logoutBtn').addEventListener('click', () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = 'login.html';
    });
    $('themeToggle').addEventListener('click', () => {
        const root = document.documentElement;
        const dark = root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
        root.dataset.theme = dark ? 'light' : 'dark';
        try { localStorage.setItem('restaurant.prefs', JSON.stringify({ theme: root.dataset.theme })); } catch (_) { /* تجاهل */ }
    });

    /* ---------- تأكيد التسليم (يدوي + كاميرا) ---------- */
    const qrTokenInput = $('qrTokenInput');
    const verifyQrBtn = $('verifyQrBtn');
    const toggleCameraBtn = $('toggleCameraBtn');
    const qrLog = [];
    let html5QrCode = null;
    let isScanning = false;

    qrTokenInput.addEventListener('input', () => { qrTokenInput.value = qrTokenInput.value.toUpperCase().replace(/\s/g, ''); });

    async function verifyQrToken(rawToken) {
        const tokenValue = String(rawToken || '').trim().toUpperCase();
        if (!/^QR-(RES|DON)-/.test(tokenValue)) return showAlert('الرمز غير صحيح. يجب أن يبدأ بـ QR-RES- أو QR-DON-', 'danger');

        const label = verifyQrBtn.innerHTML;
        setBusy(verifyQrBtn, true);
        try {
            const data = await apiRequest('/reservations/verify-qr', 'POST', { qr_code_token: tokenValue });
            if (data?.error) {
                showAlert(data.error, 'danger');
            } else {
                showAlert(data?.message || 'تم تأكيد التسليم');
                if (navigator.vibrate) navigator.vibrate(120);
                qrLog.unshift({ token: tokenValue, time: new Date().toLocaleTimeString('ar-JO', { hour: '2-digit', minute: '2-digit' }) });
                $('qrHistoryList').innerHTML = qrLog.slice(0, 3).map((i) =>
                    `<li><span><i class="bi bi-check-circle-fill"></i> <span class="mono" dir="ltr">${esc(i.token)}</span></span><span class="hint">${esc(i.time)}</span></li>`).join('');
                $('qrHistory').hidden = false;
                qrTokenInput.value = '';
                loadMyMeals();
            }
        } catch (_) {
            showAlert('تعذر الاتصال بالخادم.', 'danger');
        }
        setBusy(verifyQrBtn, false, label);
        qrTokenInput.focus();
    }

    $('verifyQrForm').addEventListener('submit', (e) => { e.preventDefault(); verifyQrToken(qrTokenInput.value); });

    async function stopCamera() {
        if (html5QrCode && isScanning) {
            try { await html5QrCode.stop(); html5QrCode.clear(); } catch (err) { console.error(err); }
        }
        isScanning = false;
        $('qrReaderContainer').hidden = true;
        toggleCameraBtn.innerHTML = '<i class="bi bi-camera-fill"></i> مسح بالكاميرا';
        toggleCameraBtn.classList.remove('on');
    }

    toggleCameraBtn.addEventListener('click', async () => {
        if (isScanning) return stopCamera();
        if (!window.Html5Qrcode) return showAlert('تعذر تحميل مكتبة المسح. تحقق من الاتصال بالإنترنت.', 'danger');

        $('qrReaderContainer').hidden = false;
        toggleCameraBtn.innerHTML = '<i class="bi bi-stop-circle"></i> إيقاف الكاميرا';
        toggleCameraBtn.classList.add('on');
        html5QrCode = new Html5Qrcode('qrReader');
        try {
            await html5QrCode.start(
                { facingMode: 'environment' },
                { fps: 10, qrbox: { width: 220, height: 220 } },
                async (decodedText) => {
                    qrTokenInput.value = decodedText.trim().toUpperCase();
                    await stopCamera();
                    await verifyQrToken(decodedText);
                },
                () => {}
            );
            isScanning = true;
        } catch (_) {
            showAlert('تعذّر تشغيل الكاميرا. تأكد من منح الإذن وتشغيل الصفحة عبر HTTPS أو localhost.', 'danger');
            await stopCamera();
        }
    });
    window.addEventListener('pagehide', stopCamera);

    /* ---------- تشغيل ---------- */
    setDefaultTimes();
    updateTypeUI();
    loadMyMeals();
    loadForecastSummary();
    setInterval(() => { if (!document.hidden) { updateStats(); renderMeals(); } }, 60000);
})();