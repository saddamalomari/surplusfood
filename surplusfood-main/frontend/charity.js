(function () {
    'use strict';

    /* ---------- حماية الصفحة للجمعيات فقط ---------- */
    let user = null;
    try { user = JSON.parse(localStorage.getItem('user') || 'null'); } catch (_) { /* تجاهل */ }
    const token = localStorage.getItem('token');
    if (!token || !user || user.role !== 'charity') {
        alert('هذه الصفحة مخصصة لحسابات الجمعيات الخيرية فقط.');
        window.location.href = 'login.html';
        return;
    }

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const isTrue = (v) => v === true || Number(v) === 1;
    const PREF = 'charity.prefs';

    const state = {
        verified: isTrue(user.is_verified),
        dedicated: [], available: [], history: [],
        err: {}, tab: 'all', claim: null, loaded: false,
    };

    /* ---------- الوقت المتبقي ---------- */
    const msLeft = (d) => new Date(d).getTime() - Date.now();
    function leftText(ms) {
        if (Number.isNaN(ms)) return '—';
        if (ms <= 0) return 'انتهت المهلة';
        const m = Math.floor(ms / 60000);
        if (m < 60) return `${Math.max(m, 1)} د`;
        const h = Math.floor(m / 60);
        return h < 24 ? `${h} س ${m % 60} د` : `${Math.floor(h / 24)} يوم`;
    }
    const urgency = (ms) => (ms <= 0 ? 'expired' : ms < 3600000 ? 'urgent' : ms < 10800000 ? 'soon' : 'ok');
    const countdown = (d) => {
        const ms = msLeft(d);
        return `<span class="countdown ${urgency(ms)}" data-deadline="${esc(d)}"><i class="bi bi-stopwatch"></i> <span>${leftText(ms)}</span></span>`;
    };
    function updateCountdowns() {
        document.querySelectorAll('.countdown[data-deadline]').forEach((el) => {
            const ms = msLeft(el.dataset.deadline);
            el.className = `countdown ${urgency(ms)}`;
            el.lastElementChild.textContent = leftText(ms);
        });
    }

    /* ---------- إشعارات ---------- */
    function toast(msg, type = 'success') {
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.textContent = msg;
        $('toasts').appendChild(el);
        setTimeout(() => el.remove(), 4500);
    }

    /* ---------- الاتصال بالخادم ---------- */
    async function call(path, method, body) {
        const res = method || body ? await apiRequest(path, method, body) : await apiRequest(path);
        return res;
    }
    const skeletons = (n = 3) => '<div class="skeleton"></div>'.repeat(n);
    const emptyBox = (icon, text, extra = '') => `<div class="empty"><i class="bi ${icon}"></i>${text}${extra}</div>`;
    const errorBox = (key) => emptyBox('bi-wifi-off', esc(state.err[key]), `<br><button class="btn btn-ghost" data-action="retry">إعادة المحاولة</button>`);

    /* ---------- البطاقات ---------- */
    const mealQty = (m) => Number(m.quantity_available ?? m.quantity ?? 0);
    const allergenTag = (a) => (a && a !== 'لا يوجد' ? `<span class="tag red"><i class="bi bi-exclamation-triangle"></i> حساسية: ${esc(a)}</span>` : '');

    function claimButton(m, dedicated) {
        if (!state.verified) return '<button class="btn btn-muted" disabled><i class="bi bi-lock-fill"></i> بانتظار توثيق الحساب للحجز</button>';
        if (msLeft(m.pickup_deadline) <= 0) return '<button class="btn btn-muted" disabled>انتهت المهلة</button>';
        return `<button class="btn ${dedicated ? 'btn-blue' : 'btn-primary'}" data-action="claim" data-id="${esc(m.meal_id)}">
            <i class="bi bi-hand-thumbs-up"></i> ${dedicated ? 'تأكيد حجز التبرع المخصص' : 'حجز التبرع للاستلام'}</button>`;
    }

    function mealCard(m, dedicated) {
        const provider = m.business_name || (m.restaurant_id ? `مزوّد #${m.restaurant_id}` : '');
        return `
        <article class="meal-card ${dedicated ? 'dedicated' : ''} u-${urgency(msLeft(m.pickup_deadline))}">
            <div class="card-top">
                ${dedicated ? '<span class="tag blue"><i class="bi bi-stars"></i> مخصص لجمعيتكم</span>' : '<span class="tag"><i class="bi bi-gift"></i> تبرع مجاني</span>'}
                <span class="qty">الكمية: ${fmt(mealQty(m))}</span>
            </div>
            <h3>${esc(m.title)}</h3>
            ${provider || m.address ? `<p class="provider"><i class="bi bi-shop"></i> ${esc(provider)}${m.address ? ` — ${esc(m.address)}` : ''}</p>` : ''}
            <p class="desc">${esc(m.description || 'وجبات جاهزة للتوزيع الخيري.')}</p>
            <div class="chips">
                ${countdown(m.pickup_deadline)}
                <span class="tag gray"><i class="bi bi-thermometer-half"></i> ${esc(m.storage_method || 'حرارة الغرفة')}</span>
                ${allergenTag(m.allergens)}
            </div>
            <p class="hint"><i class="bi bi-clock"></i> آخر استلام: ${esc(new Date(m.pickup_deadline).toLocaleString('ar-JO'))}</p>
            ${claimButton(m, dedicated)}
        </article>`;
    }

    const STATUS = {
        claimed: { text: 'بانتظار الاستلام', cls: 'amber' },
        picked_up: { text: 'تم الاستلام', cls: '' },
        cancelled: { text: 'ملغى', cls: 'gray' },
    };

    function historyCard(item) {
        const st = STATUS[item.status] || { text: item.status, cls: 'gray' };
        const claimed = item.status === 'claimed';
        return `
        <article class="meal-card ${claimed ? u(item) : ''}" style="${claimed ? '' : 'border-top-color: var(--border)'}">
            <div class="card-top">
                <span class="tag ${st.cls}">${esc(st.text)}</span>
                <small class="hint">#${esc(item.donation_id)}</small>
            </div>
            <h3>${esc(item.title)}</h3>
            ${item.business_name || item.address ? `<p class="provider"><i class="bi bi-shop"></i> ${esc(item.business_name || '')}${item.address ? ` — ${esc(item.address)}` : ''}</p>` : ''}
            <div class="chips">
                <span class="tag gray">الكمية المحجوزة: ${fmt(item.quantity)}</span>
                ${claimed ? countdown(item.pickup_deadline) : ''}
            </div>
            ${claimed ? `
                <div class="qr-box" data-action="qr" data-id="${esc(item.donation_id)}" role="button" tabindex="0" aria-label="تكبير رمز الاستلام">
                    <div id="don-qr-${esc(item.donation_id)}"></div>
                    <span class="qr-hint"><i class="bi bi-arrows-fullscreen"></i> اضغط للتكبير</span>
                </div>
                <div class="btn-row">
                    <button class="btn btn-ghost" data-action="copy" data-token="${esc(item.qr_code_token)}"><i class="bi bi-clipboard"></i> نسخ الكود</button>
                    <button class="btn btn-ghost" data-action="cancel" data-id="${esc(item.donation_id)}" style="color: var(--red)"><i class="bi bi-x-circle"></i> إلغاء الحجز</button>
                </div>` : `
                <p class="hint" style="margin-top:auto; border-top:1px solid var(--border); padding-top:8px">الكود: <span class="token">${esc(item.qr_code_token)}</span></p>`}
        </article>`;
    }
    const u = (item) => `u-${urgency(msLeft(item.pickup_deadline))}`;

    /* ---------- العرض ---------- */
    function renderHeader() {
        $('charityWelcome').innerHTML = `مرحباً، ${esc(user.full_name)} ` +
            (state.verified ? '<span class="pill ok"><i class="bi bi-patch-check-fill"></i> حساب موثّق</span>'
                            : '<span class="pill wait"><i class="bi bi-hourglass-split"></i> قيد التوثيق</span>');
        $('verifyBanner').hidden = state.verified;
    }

    function dedicatedList() {
        return state.dedicated.filter((x) => x.status === 'active' && mealQty(x) > 0 && msLeft(x.pickup_deadline) > 0);
    }
    function availableList() {
        const dedIds = new Set(dedicatedList().map((x) => String(x.meal_id)));
        const q = $('availSearch').value.trim().toLowerCase();
        const by = { soon: (a, b) => new Date(a.pickup_deadline) - new Date(b.pickup_deadline), qty: (a, b) => mealQty(b) - mealQty(a), name: (a, b) => String(a.title).localeCompare(String(b.title), 'ar') }[$('availSort').value];
        return state.available
            .filter((m) => !dedIds.has(String(m.meal_id)))
            .filter((m) => [m.title, m.business_name, m.address].join(' ').toLowerCase().includes(q))
            .sort(by);
    }

    function renderDedicated() {
        const list = dedicatedList();
        $('dedicatedDonationsSection').hidden = list.length === 0;
        $('dedicatedCountBadge').textContent = `${list.length} تبرع مخصص`;
        $('dedicatedDonationsGrid').innerHTML = list.sort((a, b) => new Date(a.pickup_deadline) - new Date(b.pickup_deadline)).map((m) => mealCard(m, true)).join('');
    }

    function renderAvailable() {
        const grid = $('availableDonationsGrid');
        if (!state.loaded) { grid.innerHTML = skeletons(); return; }
        if (state.err.available) { grid.innerHTML = errorBox('available'); return; }
        const list = availableList();
        $('availCount').textContent = `${list.length} متاح`;
        grid.innerHTML = list.length
            ? list.map((m) => mealCard(m, false)).join('')
            : emptyBox('bi-inbox', $('availSearch').value ? 'لا توجد نتائج مطابقة لبحثك.' : 'لا توجد تبرعات متاحة حالياً. سنحدّث القائمة تلقائياً كل دقيقة.');
    }

    function renderHistory() {
        const grid = $('myDonationsGrid');
        const counts = { all: state.history.length };
        Object.keys(STATUS).forEach((k) => (counts[k] = state.history.filter((h) => h.status === k).length));
        $('historyTabs').innerHTML = [['all', 'الكل'], ['claimed', 'بانتظار الاستلام'], ['picked_up', 'تم الاستلام'], ['cancelled', 'ملغى']]
            .map(([k, label]) => `<button class="tab ${state.tab === k ? 'active' : ''}" role="tab" aria-selected="${state.tab === k}" data-action="tab" data-tab="${k}">${label}<b>${counts[k] ?? 0}</b></button>`).join('');

        if (!state.loaded) { grid.innerHTML = skeletons(); return; }
        if (state.err.history) { grid.innerHTML = errorBox('history'); return; }
        const list = state.history.filter((h) => state.tab === 'all' || h.status === state.tab);
        grid.innerHTML = list.length ? list.map(historyCard).join('')
            : emptyBox('bi-bag', state.history.length ? 'لا توجد عناصر في هذا التصنيف.' : 'لم تقم الجمعية بحجز أي تبرعات بعد. ابدأ من قائمة التبرعات المتاحة.');

        list.filter((h) => h.status === 'claimed').forEach((h) => {
            const box = $(`don-qr-${h.donation_id}`);
            if (box && window.QRCode) new QRCode(box, { text: String(h.qr_code_token), width: 112, height: 112 });
        });
    }

    function renderStats() {
        $('dedicatedStatCount').textContent = dedicatedList().length;
        $('availableStatCount').textContent = availableList().length;
        $('pendingStatCount').textContent = state.history.filter((h) => h.status === 'claimed').length;
        $('receivedStatCount').textContent = fmt(state.history.filter((h) => h.status === 'picked_up').reduce((a, h) => a + Number(h.quantity || 0), 0));
    }

    function renderNext() {
        const box = $('nextPickup');
        const pending = state.history.filter((h) => h.status === 'claimed' && msLeft(h.pickup_deadline) > 0)
            .sort((a, b) => new Date(a.pickup_deadline) - new Date(b.pickup_deadline));
        if (!pending.length) { box.hidden = true; return; }
        const first = pending[0];
        box.hidden = false;
        box.innerHTML = `
            <div style="display:flex;gap:12px;align-items:center"><i class="bi bi-bell-fill" style="font-size:1.4rem"></i>
            <div><strong>لديك ${pending.length} حجز بانتظار الاستلام.</strong>
            أقربها «${esc(first.title)}» ${countdown(first.pickup_deadline)}</div></div>
            <button class="btn btn-blue" data-action="show-pending"><i class="bi bi-qr-code"></i> عرض رموز الاستلام</button>`;
    }

    function renderAll() {
        renderHeader(); renderDedicated(); renderAvailable(); renderHistory(); renderStats(); renderNext();
    }

    /* ---------- التحميل ---------- */
    async function loadAll(silent) {
        const btn = $('refreshBtn');
        btn.classList.add('spin');
        if (!silent && !state.loaded) renderAll();

        const lookupId = user.charity_id || user.user_id || user.id;
        const tasks = {
            dedicated: async () => {
                if (!lookupId) return [];
                const res = await call(`/forecast/charity-donations/${lookupId}`);
                return Array.isArray(res?.donations) ? res.donations : [];
            },
            available: async () => { const r = await call('/donations/available'); if (!Array.isArray(r)) throw new Error(r?.error || 'تعذر تحميل التبرعات المتاحة'); return r; },
            history: async () => { const r = await call('/donations/my-donations'); if (!Array.isArray(r)) throw new Error(r?.error || 'تعذر تحميل سجل التبرعات'); return r; },
        };
        await Promise.all(Object.entries(tasks).map(async ([key, fn]) => {
            try { state[key] = await fn(); delete state.err[key]; }
            catch (e) { if (key !== 'dedicated') state.err[key] = e.message || 'تعذر الاتصال بالخادم'; }
        }));
        state.loaded = true;
        btn.classList.remove('spin');
        renderAll();
    }

    /* ---------- نوافذ ---------- */
    const claimDlg = $('claimDialog');
    function setClaimError(msg) { $('claimError').hidden = !msg; $('claimError').textContent = msg || ''; $('claimQty').classList.toggle('invalid', Boolean(msg)); }

    function openClaim(id) {
        const m = [...state.dedicated, ...state.available].find((x) => String(x.meal_id) === String(id));
        if (!m) return;
        const max = Math.floor(mealQty(m));
        state.claim = { id: Number(id), max };
        $('claimInfo').innerHTML = `${esc(m.title)} — آخر استلام بعد ${esc(leftText(msLeft(m.pickup_deadline)))}`;
        $('claimMax').textContent = `(المتاح: ${fmt(max)})`;
        $('claimQty').max = max;
        $('claimQty').value = max;
        setClaimError('');
        claimDlg.showModal();
        $('claimQty').select();
    }

    function stepQty(delta) {
        const input = $('claimQty');
        const next = Math.min(state.claim.max, Math.max(1, (Number(input.value) || 0) + delta));
        input.value = next; setClaimError('');
    }

    $('claimForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.claim) return;
        const qty = Number($('claimQty').value);
        if (!Number.isInteger(qty) || qty < 1) return setClaimError('أدخل كمية صحيحة (1 أو أكبر)');
        if (qty > state.claim.max) return setClaimError(`الكمية المتاحة ${fmt(state.claim.max)} فقط`);

        const btn = $('claimSubmit');
        btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> جاري الحجز';
        try {
            const data = await apiRequest('/donations/claim', 'POST', { meal_id: state.claim.id, quantity: qty });
            if (data?.error) {
                if (data.is_verified === 0) {
                    state.verified = false; user.is_verified = 0;
                    localStorage.setItem('user', JSON.stringify(user));
                }
                setClaimError(data.error);
                if (!state.verified) { claimDlg.close(); renderAll(); }
                return;
            }
            claimDlg.close();
            toast(data?.message || 'تم حجز التبرع بنجاح');
            await loadAll(true);
            state.tab = 'claimed'; renderHistory();
        } catch (err) {
            setClaimError(err.message || 'تعذر إتمام الحجز');
        } finally {
            btn.disabled = false; btn.textContent = 'تأكيد الحجز';
        }
    });
    $('claimCancel').addEventListener('click', () => claimDlg.close());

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

    async function cancelDonation(id) {
        if (!(await confirmBox('هل أنت متأكد من إلغاء حجز التبرع؟ ستعود الكمية للقائمة العامة.'))) return;
        try {
            const data = await apiRequest(`/donations/${id}/cancel`, 'PUT');
            if (data?.error) toast(data.error, 'error');
            else { toast(data?.message || 'تم إلغاء الحجز'); loadAll(true); }
        } catch (err) { toast(err.message || 'تعذر الإلغاء', 'error'); }
    }

    function openQr(id) {
        const item = state.history.find((h) => String(h.donation_id) === String(id));
        if (!item) return;
        $('qrTitle').textContent = item.title;
        $('qrBox').innerHTML = '';
        if (window.QRCode) new QRCode($('qrBox'), { text: String(item.qr_code_token), width: 230, height: 230 });
        $('qrToken').textContent = item.qr_code_token;
        $('qrCopy').dataset.token = item.qr_code_token;
        $('qrDialog').showModal();
    }
    $('qrClose').addEventListener('click', () => $('qrDialog').close());

    async function copyToken(token) {
        try { await navigator.clipboard.writeText(token); toast('تم نسخ كود الاستلام'); }
        catch (_) { toast('تعذر النسخ تلقائياً، انسخ الكود يدوياً', 'warning'); }
    }

    /* ---------- الأحداث ---------- */
    document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-action]');
        if (!el) return;
        const a = el.dataset.action;
        if (a === 'claim') openClaim(el.dataset.id);
        else if (a === 'cancel') cancelDonation(el.dataset.id);
        else if (a === 'qr') openQr(el.dataset.id);
        else if (a === 'copy') copyToken(el.dataset.token);
        else if (a === 'tab') { state.tab = el.dataset.tab; renderHistory(); }
        else if (a === 'retry') loadAll();
        else if (a === 'step') stepQty(Number(el.dataset.step));
        else if (a === 'step-max') { $('claimQty').value = state.claim.max; setClaimError(''); }
        else if (a === 'show-pending') { state.tab = 'claimed'; renderHistory(); $('historySection').scrollIntoView({ behavior: 'smooth' }); }
    });
    document.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.qr-box[data-action="qr"]')) { e.preventDefault(); openQr(e.target.dataset.id); }
    });
    $('qrCopy').addEventListener('click', (e) => copyToken(e.currentTarget.dataset.token));
    // إغلاق النوافذ بالنقر على الخلفية
    document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

    $('availSearch').addEventListener('input', () => { renderAvailable(); renderStats(); });
    $('availSort').addEventListener('change', renderAvailable);
    $('refreshBtn').addEventListener('click', () => loadAll());
    $('logoutBtn').addEventListener('click', () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = 'login.html';
    });
    $('themeToggle').addEventListener('click', () => {
        const root = document.documentElement;
        const dark = root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
        root.dataset.theme = dark ? 'light' : 'dark';
        try { localStorage.setItem(PREF, JSON.stringify({ theme: root.dataset.theme })); } catch (_) { /* تجاهل */ }
    });

    /* ---------- تحديث تلقائي ---------- */
    setInterval(updateCountdowns, 30000);
    setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) loadAll(true); }, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.loaded) { updateCountdowns(); loadAll(true); } });

    loadAll();
})();