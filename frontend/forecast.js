const BASE_API =
    typeof API_BASE_URL !== 'undefined'
        ? API_BASE_URL
        : 'https://surplusfood-qcr7.onrender.com/api';

const $ = (id) => document.getElementById(id);
const forecastForm = $('forecastForm');
const providerIdInput = $('providerId');
const targetDateInput = $('targetDate');
const safetyFactorInput = $('safetyFactor');
const safetyOut = $('safetyOut');
const generateBtn = $('generateBtn');
const statusMessage = $('statusMessage');
const totalOrdersEl = $('totalOrders');
const totalSurplusEl = $('totalSurplus');
const materialsToBuyCountEl = $('materialsToBuyCount');
const forecastDateBadge = $('forecastDateBadge');
const mealsTableBody = $('mealsTableBody');
const materialsTableBody = $('materialsTableBody');
const donateAllBtn = $('donateAllBtn');

const PREFS_KEY = 'forecast.prefs';
const state = {
    providerId: 1,
    date: null,
    meals: [],
    materials: [],
    donated: new Set(),
    matFilter: 'all',
};

/* ---------- أدوات مساعدة ---------- */
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const pad = (n) => String(n).padStart(2, '0');

function isoDate(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getDeadlineIso(hours = 3) {
    const dt = new Date(Date.now() + hours * 60 * 60 * 1000);
    return `${isoDate(dt)} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:00`;
}

function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; }
}
function savePrefs(patch) {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch })); } catch { /* تجاهل */ }
}

/* ---------- الإشعارات ---------- */
function toast(msg, type = 'success') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 4500);
}

function showStatus(msg, type = 'success', onRetry) {
    if (type === 'success') {
        statusMessage.className = 'status-msg';
        toast(msg);
        return;
    }
    statusMessage.textContent = msg;
    statusMessage.className = `status-msg ${type}`;
    if (onRetry) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = 'إعادة المحاولة';
        b.addEventListener('click', onRetry);
        statusMessage.appendChild(b);
    }
}

/* ---------- الاتصال بالخادم ---------- */
async function api(path, body, method) {
    const ctrl = new AbortController();
    // 70 ثانية: الخدمة المجانية قد تحتاج قرابة دقيقة لتستيقظ
    const timer = setTimeout(() => ctrl.abort(), 70000);
    const headers = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('token') || localStorage.getItem('authToken');
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
        const res = await fetch(`${BASE_API}${path}`, {
            method: method || (body === undefined ? 'GET' : 'POST'),
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: ctrl.signal,
        });
        let data = {};
        try { data = await res.json(); } catch { /* رد غير JSON */ }
        if (!res.ok) throw Object.assign(new Error(data.error || data.detail || (res.status === 404 ? 'هذه العملية غير مضافة في الخادم بعد' : 'تعذر إكمال الطلب')), { status: res.status });
        return data;
    } catch (err) {
        if (err.name === 'AbortError') throw new Error('انتهت مهلة الاتصال بالخادم، حاول مرة أخرى');
        if (err instanceof TypeError) throw new Error('تعذر الاتصال بالخادم. تأكد من تشغيله ثم أعد المحاولة');
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

/* ---------- العرض ---------- */
function skeletonRows(cols, rows = 3) {
    const row = `<tr class="skeleton">${'<td><span></span></td>'.repeat(cols)}</tr>`;
    return row.repeat(rows);
}

function visibleMeals() {
    const q = $('mealSearch').value.trim().toLowerCase();
    const sort = $('mealSort').value;
    const list = state.meals.filter((m) => String(m.meal_key).toLowerCase().includes(q));
    const by = {
        surplus: (a, b) => Number(b.expected_surplus_qty || 0) - Number(a.expected_surplus_qty || 0),
        orders: (a, b) => Number(b.predicted_orders || 0) - Number(a.predicted_orders || 0),
        name: (a, b) => String(a.meal_key).localeCompare(String(b.meal_key), 'ar'),
    }[sort];
    return by ? list.sort(by) : list;
}

function renderMeals() {
    if (!state.meals.length) {
        mealsTableBody.innerHTML = '<tr><td colspan="4" class="empty-cell">لا توجد توقعات وجبات لهذا المزود. جرّب رقم مزود أو تاريخاً آخر.</td></tr>';
        return;
    }
    const list = visibleMeals();
    if (!list.length) {
        mealsTableBody.innerHTML = '<tr><td colspan="4" class="empty-cell">لا توجد وجبة بهذا الاسم</td></tr>';
        return;
    }

    mealsTableBody.innerHTML = list
        .map((item) => {
            const orders = Number(item.predicted_orders || 0);
            const surplus = Number(item.expected_surplus_qty || 0);
            const share = orders + surplus > 0 ? Math.round((surplus / (orders + surplus)) * 100) : 0;
            const done = state.donated.has(item.meal_key);
            const action = done
                ? '<span class="btn btn-donate done" aria-disabled="true">تم التحويل ✓</span>'
                : surplus > 0
                ? `<button class="btn btn-donate" data-meal="${encodeURIComponent(item.meal_key)}">تحويل ${fmt(surplus)} للتبرع</button>`
                : '<span class="muted">لا يوجد فائض متوقع</span>';

            return `
                <tr>
                    <td data-label="الوجبة"><strong>${esc(item.meal_key)}</strong></td>
                    <td data-label="الطلب المتوقع">${fmt(orders)}</td>
                    <td data-label="الفائض المتوقع">
                        <div class="meter-cell">
                            <span>${fmt(surplus)}</span>
                            <div class="meter" title="${share}% من الإنتاج المتوقع"><span style="width:${share}%"></span></div>
                        </div>
                    </td>
                    <td data-label="إجراء سريع"><div class="actions">${action}
                        <button type="button" class="act" data-sale="${encodeURIComponent(item.meal_key)}">＋ مبيعات</button>
                        <button type="button" class="act" data-recipe="${encodeURIComponent(item.meal_key)}">＋ مكوّن</button></div></td>
                </tr>`;
        })
        .join('');
}

function visibleMaterials() {
    const q = $('matSearch').value.trim().toLowerCase();
    return state.materials.filter((m) => {
        const buy = Number(m.recommended_purchase_qty || 0) > 0;
        if (state.matFilter === 'buy' && !buy) return false;
        if (state.matFilter === 'ok' && buy) return false;
        return String(m.name).toLowerCase().includes(q);
    });
}

function renderMaterials() {
    if (!state.materials.length) {
        materialsTableBody.innerHTML = '<tr><td colspan="7" class="empty-cell">لا توجد بيانات مواد خام</td></tr>';
        return;
    }
    const list = visibleMaterials();
    if (!list.length) {
        materialsTableBody.innerHTML = '<tr><td colspan="7" class="empty-cell">لا توجد مواد مطابقة للتصفية الحالية</td></tr>';
        return;
    }

    materialsTableBody.innerHTML = list
        .map((mat) => {
            const buyQty = Number(mat.recommended_purchase_qty || 0);
            const needs = buyQty > 0;
            return `
                <tr>
                    <td data-label="المادة الخام"><strong>${esc(mat.name)}</strong></td>
                    <td data-label="الوحدة">${esc(mat.unit)}</td>
                    <td data-label="الرصيد الحالي">${fmt(mat.current_stock)}</td>
                    <td data-label="الكمية التقديرية + الأمان">${fmt(mat.estimated_needed_with_safety)}</td>
                    <td data-label="المطلوب شراؤه" class="${needs ? 'highlight-buy' : ''}">${fmt(buyQty)}</td>
                    <td data-label="الحالة"><span class="pill ${needs ? 'buy' : 'ok'}">${needs ? 'يحتاج شراء' : 'كافٍ'}</span></td>
                    <td data-label="إجراءات"><button type="button" class="act" data-topup="${state.materials.indexOf(mat)}">${needs ? 'تم الشراء' : 'تزويد'}</button></td>
                </tr>`;
        })
        .join('');
}

function updateSummary() {
    const orders = state.meals.reduce((a, m) => a + Number(m.predicted_orders || 0), 0);
    const surplus = state.meals.reduce((a, m) => a + Number(m.expected_surplus_qty || 0), 0);
    const buyCount = state.materials.filter((m) => Number(m.recommended_purchase_qty || 0) > 0).length;
    const pct = orders + surplus > 0 ? Math.round((surplus / (orders + surplus)) * 100) : 0;

    totalOrdersEl.textContent = fmt(orders);
    totalSurplusEl.textContent = fmt(surplus);
    materialsToBuyCountEl.textContent = fmt(buyCount);
    $('surplusPct').textContent = `${pct}%`;
    $('surplusRing').style.setProperty('--p', pct);
    $('surplusRing').setAttribute('aria-label', `نسبة الفائض ${pct}%`);
    refreshActions();
}

function refreshActions() {
    const hasSurplus = state.meals.some((m) => Number(m.expected_surplus_qty || 0) > 0 && !state.donated.has(m.meal_key));
    donateAllBtn.disabled = !hasSurplus;
    const hasMaterials = state.materials.length > 0;
    ['copyBtn', 'csvBtn', 'printBtn'].forEach((id) => ($(id).disabled = !hasMaterials));
}

/* ---------- توليد التنبؤ ---------- */
async function generate() {
    statusMessage.className = 'status-msg';
    generateBtn.disabled = true;
    generateBtn.innerHTML = 'جاري الحساب<span class="spinner"></span>';
    mealsTableBody.innerHTML = skeletonRows(4);
    materialsTableBody.innerHTML = skeletonRows(7);

    const providerId = Number(providerIdInput.value);
    const targetDate = targetDateInput.value || null;
    const safetyFactor = Number(safetyFactorInput.value);

    try {
        const data = await api('/forecast/generate', {
            provider_id: providerId,
            target_date: targetDate,
            safety_factor: safetyFactor,
        });

        state.providerId = providerId;
        state.date = data.target_date;
        state.meals = data.meal_forecasts || [];
        state.materials = data.raw_materials_to_buy || [];
        state.donated.clear();

        const time = new Date().toLocaleTimeString('ar-JO', { hour: '2-digit', minute: '2-digit' });
        forecastDateBadge.textContent = `التاريخ: ${data.target_date} · آخر تحديث ${time}`;

        updateSummary();
        renderMeals();
        renderMaterials();
        fillDatalists();
        showStatus(data.message || 'تم توليد التوقعات وقائمة المشتريات بنجاح');
    } catch (err) {
        mealsTableBody.innerHTML = '<tr><td colspan="4" class="empty-cell">تعذر تحميل البيانات</td></tr>';
        materialsTableBody.innerHTML = '<tr><td colspan="7" class="empty-cell">تعذر تحميل البيانات</td></tr>';
        showStatus(err.message, 'error', generate);
    } finally {
        generateBtn.disabled = false;
        generateBtn.textContent = 'توليد التنبؤ الآن';
    }
}

forecastForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!providerIdInput.value || Number(providerIdInput.value) < 1) {
        showStatus('أدخل رقم مزود صحيحاً (1 أو أكبر)', 'error');
        providerIdInput.focus();
        return;
    }
    savePrefs({ providerId: providerIdInput.value, safety: safetyFactorInput.value });
    generate();
});

/* ---------- التحويل (تبرع / تخفيض / جمعية) ---------- */
const convertModal = $('convertModal');
const modalMealInfo = $('modalMealInfo');
const convertModalForm = $('convertModalForm');
const convertModeSelect = $('convertMode');
const discountFields = $('discountFields');
const charityField = $('charityField');
const charitySelect = $('charitySelect');
const originalPriceInput = $('originalPrice');
const discountedPriceInput = $('discountedPrice');
const confirmConvertBtn = $('confirmConvertBtn');
const cancelConvertBtn = $('cancelConvertBtn');
const modalError = $('modalError');

let pendingConversion = null; // { items: [...], bulk: bool }
let charitiesLoaded = false;

const MODE_HINTS = {
    donation: 'يظهر الفائض في قائمة التبرع المجانية العامة (غير مخصص لجمعية محددة).',
    discounted: 'يُعرض الفائض للبيع بسعر مخفّض بدل إهداره.',
    charity: 'يُخصَّص الفائض لجمعية محددة تستلمه مباشرة.',
};

async function loadCharities() {
    try {
        const data = await api('/forecast/charities');
        const list = data.charities || [];
        if (list.length) {
            charitySelect.innerHTML =
                '<option value="">-- اختر جمعية --</option>' +
                list
                    .map((c) => {
                        const id = c.charity_id ?? c.id;
                        const name = c.name ?? c.charity_name ?? `جمعية #${id}`;
                        return `<option value="${esc(id)}">${esc(name)}</option>`;
                    })
                    .join('');
            charitiesLoaded = true;
        }
    } catch (_) {
        // تجاهل في حال عدم توفر جمعيات
    }
}
loadCharities();

function setModalError(msg, field) {
    modalError.hidden = !msg;
    modalError.textContent = msg || '';
    [originalPriceInput, discountedPriceInput, charitySelect].forEach((el) => el.classList.remove('invalid'));
    if (field) { field.classList.add('invalid'); field.focus(); }
}

function updateModeUI() {
    const mode = convertModeSelect.value;
    discountFields.style.display = mode === 'discounted' ? 'grid' : 'none';
    charityField.style.display = mode === 'charity' ? 'flex' : 'none';

    // تصفير اختيار الجمعية عند الخروج من وضع التخصيص لجمعية
    if (mode !== 'charity') {
        charitySelect.value = '';
    } else if (!charitiesLoaded) {
        loadCharities();
    }

    $('modeHint').textContent = MODE_HINTS[mode];
    setModalError('');
    updateDiscountPreview();
}

function updateDiscountPreview() {
    const el = $('discountPreview');
    const o = Number(originalPriceInput.value);
    const d = Number(discountedPriceInput.value);
    el.className = 'discount-preview';
    if (!o || !d) { el.textContent = ''; return; }
    if (d >= o) { el.textContent = 'السعر المخفّض يجب أن يكون أقل من السعر الأصلي'; el.classList.add('bad'); return; }
    el.textContent = `نسبة التخفيض ${Math.round((1 - d / o) * 100)}% (توفير ${fmt(o - d)} دينار للوحدة)`;
    el.classList.add('good');
}

function closeConvertModal() {
    if (convertModal.open) convertModal.close();
    charitySelect.value = '';
    pendingConversion = null;
}

function openConvertModal(items) {
    const bulk = items.length > 1;
    pendingConversion = { items, bulk };

    convertModeSelect.value = 'donation';
    convertModeSelect.querySelector('option[value="discounted"]').disabled = bulk;
    originalPriceInput.value = '';
    discountedPriceInput.value = '';
    charitySelect.value = '';
    $('convertTitle').textContent = bulk ? 'تحويل كل الفائض' : 'تحديد نوع تحويل الفائض';

    if (bulk) {
        const total = items.reduce((a, m) => a + Number(m.expected_surplus_qty || 0), 0);
        modalMealInfo.textContent = `${items.length} أصناف | إجمالي الفائض: ${fmt(total)}`;
    } else {
        modalMealInfo.textContent = `الوجبة: ${items[0].meal_key} | الكمية الفائضة: ${fmt(items[0].expected_surplus_qty)}`;
    }
    updateModeUI();
    convertModal.showModal();
    convertModeSelect.focus();
}

function convertMeal(item, hours, extra = {}) {
    const mode = extra.mode || 'donation';
    const isCharity = mode === 'charity' && extra.charity_id != null;

    return api('/forecast/convert-surplus-to-meal', {
        provider_id: state.providerId,
        title: `فائض وجبة ${item.meal_key}`,
        description: 'وجبات فائضة صالحة للاستهلاك تم تحويلها من شاشة التنبؤ وإدارة الفائض',
        quantity_available: Number(item.expected_surplus_qty || 0),
        pickup_deadline: getDeadlineIso(hours),
        ...extra,
        charity_id: isCharity ? Number(extra.charity_id) : null,
        is_charity_exclusive: isCharity,
    });
}

convertModeSelect.addEventListener('change', updateModeUI);
originalPriceInput.addEventListener('input', () => { updateDiscountPreview(); setModalError(''); });
discountedPriceInput.addEventListener('input', () => { updateDiscountPreview(); setModalError(''); });
charitySelect.addEventListener('change', () => setModalError(''));
cancelConvertBtn.addEventListener('click', closeConvertModal);
convertModal.addEventListener('cancel', () => { charitySelect.value = ''; pendingConversion = null; });
convertModal.addEventListener('click', (e) => { if (e.target === convertModal) closeConvertModal(); });

mealsTableBody.addEventListener('click', (e) => {
    const btn = e.target.closest('button.btn-donate');
    if (!btn) return;
    const item = state.meals.find((m) => m.meal_key === decodeURIComponent(btn.dataset.meal));
    if (item) openConvertModal([item]);
});

donateAllBtn.addEventListener('click', () => {
    const items = state.meals.filter((m) => Number(m.expected_surplus_qty || 0) > 0 && !state.donated.has(m.meal_key));
    if (items.length) openConvertModal(items);
});

convertModalForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingConversion) return;

    const { items, bulk } = pendingConversion;
    const mode = convertModeSelect.value;
    const extra = {
        mode,
        charity_id: null,
        is_charity_exclusive: false,
    };

    if (mode === 'discounted') {
        const o = Number(originalPriceInput.value);
        const d = Number(discountedPriceInput.value);
        if (!(o > 0)) return setModalError('أدخل السعر الأصلي', originalPriceInput);
        if (!(d > 0)) return setModalError('أدخل السعر بعد التخفيض', discountedPriceInput);
        if (d >= o) return setModalError('السعر المخفّض يجب أن يكون أقل من السعر الأصلي', discountedPriceInput);
        extra.original_price = o;
        extra.discounted_price = d;
    } else if (mode === 'charity') {
        const charityId = Number(charitySelect.value);
        if (!charityId) return setModalError('اختر الجمعية التي ستستلم الفائض', charitySelect);
        extra.charity_id = charityId;
        extra.is_charity_exclusive = true;
    }

    setModalError('');
    const hours = Number($('pickupHours').value);
    confirmConvertBtn.disabled = true;
    confirmConvertBtn.innerHTML = 'جاري التنفيذ<span class="spinner"></span>';

    try {
        if (!bulk) {
            const item = items[0];
            const data = await convertMeal(item, hours, extra);
            state.donated.add(item.meal_key);
            toast(`${data.message || 'تم تحويل الفائض بنجاح'} (رقم الوجبة: ${data.meal_id})`);
        } else {
            let failed = 0;
            for (const item of items) {
                try { await convertMeal(item, hours, extra); state.donated.add(item.meal_key); }
                catch { failed++; }
            }
            if (failed) showStatus(`تم تحويل ${items.length - failed} صنف وتعذر تحويل ${failed}. يمكنك إعادة المحاولة للباقي.`, 'error');
            else toast(`تم تحويل ${items.length} أصناف بنجاح`);
        }
        closeConvertModal();
        renderMeals();
        refreshActions();
    } catch (err) {
        setModalError(err.message);
    } finally {
        confirmConvertBtn.disabled = false;
        confirmConvertBtn.textContent = 'تأكيد التحويل';
    }
});

/* ---------- تصدير المشتريات ---------- */
function download(filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

$('csvBtn').addEventListener('click', () => {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['المادة الخام', 'الوحدة', 'الرصيد الحالي', 'الكمية التقديرية + الأمان', 'المطلوب شراؤه'];
    const rows = visibleMaterials().map((m) =>
        [m.name, m.unit, m.current_stock, m.estimated_needed_with_safety, m.recommended_purchase_qty].map(q).join(',')
    );
    download(`purchases-${state.date || 'forecast'}.csv`, '\uFEFF' + [head.map(q).join(','), ...rows].join('\r\n'), 'text/csv;charset=utf-8');
    toast('تم تصدير قائمة المشتريات');
});

$('copyBtn').addEventListener('click', async () => {
    const lines = state.materials
        .filter((m) => Number(m.recommended_purchase_qty || 0) > 0)
        .map((m) => `• ${m.name}: ${fmt(m.recommended_purchase_qty)} ${m.unit}`);
    if (!lines.length) return toast('لا توجد مواد تحتاج شراء حالياً');
    try {
        await navigator.clipboard.writeText(`قائمة مشتريات ${state.date || ''}\n${lines.join('\n')}`);
        toast('تم نسخ قائمة المشتريات، جاهزة للإرسال للمورد');
    } catch {
        showStatus('تعذر النسخ تلقائياً. استخدم تصدير CSV بدلاً من ذلك', 'error');
    }
});

$('printBtn').addEventListener('click', () => window.print());

/* ---------- الفلاتر والبحث ---------- */
$('mealSearch').addEventListener('input', renderMeals);
$('mealSort').addEventListener('change', renderMeals);
$('matSearch').addEventListener('input', renderMaterials);

document.querySelectorAll('.seg').forEach((b) =>
    b.addEventListener('click', () => {
        document.querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === b));
        state.matFilter = b.dataset.filter;
        renderMaterials();
    })
);

/* ---------- التاريخ وهامش الأمان ---------- */
function syncChips() {
    document.querySelectorAll('.chip').forEach((c) => {
        const off = c.dataset.offset;
        const val = off === '' ? '' : (() => { const d = new Date(); d.setDate(d.getDate() + Number(off)); return isoDate(d); })();
        c.classList.toggle('on', targetDateInput.value === val);
    });
}

document.querySelectorAll('.chip').forEach((c) =>
    c.addEventListener('click', () => {
        const off = c.dataset.offset;
        if (off === '') targetDateInput.value = '';
        else { const d = new Date(); d.setDate(d.getDate() + Number(off)); targetDateInput.value = isoDate(d); }
        syncChips();
    })
);
targetDateInput.addEventListener('input', syncChips);

function updateSafetyLabel() {
    safetyOut.textContent = `${Math.round(Number(safetyFactorInput.value) * 100)}%`;
}
safetyFactorInput.addEventListener('input', updateSafetyLabel);

/* ---------- الوضع الليلي والقائمة ---------- */
$('themeToggle').addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme === 'dark' ||
        (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    savePrefs({ theme: next });
});

$('menuToggle').addEventListener('click', (e) => {
    const open = $('navLinks').classList.toggle('open');
    e.currentTarget.setAttribute('aria-expanded', open);
});

/* ---------- الإدارة التشغيلية ---------- */
const refreshOpsBtn = $('refreshOpsBtn');
const materialForm = $('materialForm');
const recipeForm = $('recipeForm');
const salesForm = $('salesForm');
const recipeMaterialSelect = $('recipeMaterialSelect');
const salesDateInput = $('salesDate');
const ops = { materials: [], recipes: [], sales: [] };
const editing = { material: null, recipe: null, sales: null };

const pid = () => Number(providerIdInput.value);
const materialIdOf = (r) => r.material_id ?? ops.materials.find((m) => m.material_name === r.material_name)?.material_id;
const rowActions = (kind, i, extra = '') =>
    `<div class="actions">${extra}<button type="button" class="act" data-edit="${kind}" data-i="${i}">تعديل</button><button type="button" class="act danger" data-del="${kind}" data-i="${i}">حذف</button></div>`;

function fillDatalists() {
    const meals = new Set([...ops.recipes.map((r) => r.meal_key), ...state.meals.map((m) => m.meal_key)]);
    $('mealKeys').innerHTML = [...meals].map((m) => `<option value="${esc(m)}">`).join('');
    $('materialNames').innerHTML = ops.materials.map((m) => `<option value="${esc(m.material_name)}">`).join('');
}

function fillTable(bodyId, kind, cols, emptyText, text, row) {
    const q = document.querySelector(`.ops-search[data-kind="${kind}"]`).value.trim().toLowerCase();
    const list = ops[`${kind}s`];
    const html = list.map((x, i) => (text(x).toLowerCase().includes(q) ? `<tr>${row(x, i)}</tr>` : '')).join('');
    $(bodyId).innerHTML = html || `<tr><td colspan="${cols}" class="empty-cell">${list.length ? 'لا توجد نتائج مطابقة' : emptyText}</td></tr>`;
}

function renderOps() {
    $('materialsCount').textContent = fmt(ops.materials.length);
    $('recipesCount').textContent = fmt(ops.recipes.length);
    $('salesCount').textContent = fmt(ops.sales.length);

    const selected = recipeMaterialSelect.value;
    recipeMaterialSelect.innerHTML =
        '<option value="">-- اختر المادة الخام --</option>' +
        ops.materials.map((m) => `<option value="${esc(m.material_id)}">${esc(m.material_name)} (${esc(m.unit)})</option>`).join('');
    recipeMaterialSelect.value = selected;

    fillTable('currentMaterialsBody', 'material', 4, 'لا توجد مواد خام مسجلة بعد.', (m) => String(m.material_name), (m, i) => {
        const stock = Number(m.current_stock || 0);
        return `<td data-label="المادة الخام"><strong>${esc(m.material_name)}</strong></td>
            <td data-label="الوحدة">${esc(m.unit)}</td>
            <td data-label="الرصيد الحالي"><span class="mono">${fmt(stock)}</span> ${stock <= 0 ? '<span class="pill buy">نفد المخزون</span>' : ''}</td>
            <td data-label="إجراءات">${rowActions('material', i, `<button type="button" class="act primary" data-stock="${i}">＋ تزويد</button>`)}</td>`;
    });
    fillTable('currentRecipesBody', 'recipe', 4, 'لا توجد وصفات مسجلة بعد.', (r) => `${r.meal_key} ${r.material_name}`, (r, i) =>
        `<td data-label="الوجبة"><strong>${esc(r.meal_key)}</strong></td>
         <td data-label="المادة الخام"><span class="tag">${esc(r.material_name)}</span></td>
         <td data-label="الاستهلاك / وجبة"><span class="mono">${fmt(r.quantity_per_unit)}</span> ${esc(r.unit)}</td>
         <td data-label="إجراءات">${rowActions('recipe', i)}</td>`);
    fillDatalists();
}

function renderSales() {
    const q = document.querySelector('.ops-search[data-kind="sales"]').value.trim().toLowerCase();
    const html = ops.sales.map((s, i) => `${s.meal_key} ${s.sale_date}`.toLowerCase().includes(q) ? `<tr>
        <td data-label="التاريخ">${esc(String(s.sale_date).slice(0, 10))}</td>
        <td data-label="الوجبة"><strong>${esc(s.meal_key)}</strong></td>
        <td data-label="المحضّر">${fmt(s.prepared_qty)}</td>
        <td data-label="المباع">${fmt(s.sold_qty)}</td>
        <td data-label="الفائض">${fmt(Math.max(0, s.prepared_qty - s.sold_qty))}</td>
        <td data-label="إجراءات">${rowActions('sales', i)}</td></tr>` : '').join('');
    $('salesBody').innerHTML = html || `<tr><td colspan="6" class="empty-cell">${ops.salesError || (ops.sales.length ? 'لا توجد نتائج مطابقة' : 'لا توجد مبيعات مسجلة بعد.')}</td></tr>`;
}

async function loadOperationalData() {
    const providerId = pid();
    if (!providerId) return;

    refreshOpsBtn.disabled = true;
    refreshOpsBtn.innerHTML = 'جاري التحديث<span class="spinner"></span>';
    // كل جدول يُحمّل مستقلاً حتى لا يُسقط فشلُ أحدها البقية
    const [mat, rec, sal] = await Promise.allSettled([
        api(`/forecast/materials/${providerId}`),
        api(`/forecast/recipes/${providerId}`),
        api(`/forecast/sales/${providerId}`),
    ]);
    ops.materials = mat.value?.materials || [];
    ops.recipes = rec.value?.recipes || [];
    ops.sales = sal.value?.sales || [];
    ops.salesError = sal.status === 'rejected' ? esc(sal.reason.message) : '';
    renderOps();
    renderSales();
    const failed = [mat, rec].find((r) => r.status === 'rejected');
    if (failed) toast(failed.reason.message, 'error');
    refreshOpsBtn.disabled = false;
    refreshOpsBtn.textContent = 'تحديث البيانات';
}

/* ---------- نوافذ الإضافة والتعديل ---------- */
const TITLES = {
    material: ['إضافة مادة خام', 'تعديل مادة خام', 'حفظ / تزويد المخزون'],
    recipe: ['إضافة مكوّن وصفة', 'تعديل مكوّن وصفة', 'حفظ مكوّن الوصفة'],
    sales: ['تسجيل مبيعات يومية', 'تعديل سجل مبيعات', 'تسجيل المبيعات وخصم المخزون'],
};

function setUnit(value) {
    const sel = $('materialUnit');
    if (![...sel.options].some((o) => o.value === value)) sel.add(new Option(value, value));
    sel.value = value;
}

function openForm(kind, item = null, preset = {}) {
    const form = $(`${kind}Form`);
    form.reset();
    editing[kind] = item;
    form.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
    form.querySelector('.modal-error').hidden = true;
    const info = $(`${kind}Info`);
    info.hidden = true;
    $(`${kind}Title`).textContent = TITLES[kind][item ? 1 : 0];
    form.querySelector('[type="submit"]').textContent = item ? 'حفظ التعديلات' : TITLES[kind][2];

    if (kind === 'material') {
        $('minStockGroup').hidden = !item;
        document.querySelector('label[for="materialStock"]').textContent = item ? 'الرصيد الحالي (القيمة الجديدة)' : 'الكمية المضافة';
        const src = item || preset;
        $('materialName').value = src.material_name || '';
        if (src.unit) setUnit(src.unit);
        $('materialStock').value = item ? item.current_stock : preset.quantity ?? 10;
        $('materialMin').value = item?.min_stock ?? '';
    }
    if (kind === 'recipe') {
        $('recipeMealKey').readOnly = !!item;
        recipeMaterialSelect.disabled = !!item;
        $('recipeMealKey').value = item?.meal_key || preset.meal_key || '';
        recipeMaterialSelect.value = item ? materialIdOf(item) ?? '' : '';
        $('recipeQtyPerUnit').value = item?.quantity_per_unit ?? '';
    }
    if (kind === 'sales') {
        $('salesMealKey').readOnly = salesDateInput.readOnly = !!item;
        $('salesMealKey').value = item?.meal_key || preset.meal_key || '';
        salesDateInput.value = item ? String(item.sale_date).slice(0, 10) : isoDate(new Date());
        if (item) {
            $('preparedQty').value = item.prepared_qty;
            $('soldQty').value = item.sold_qty;
            info.textContent = 'سيُعاد حساب رصيد المواد الخام حسب فرق الكمية المباعة.';
            info.hidden = false;
        }
        updateSalesPreview();
    }
    $(`${kind}Dialog`).showModal();
}

async function runForm(form, task) {
    const btn = form.querySelector('button[type="submit"]');
    const error = form.querySelector('.modal-error');
    const label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = 'جاري الحفظ<span class="spinner"></span>';
    error.hidden = true;
    try {
        const data = await task();
        form.closest('dialog').close();
        toast(data.message || 'تم الحفظ');
        await loadOperationalData();
    } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
    } finally {
        btn.disabled = false;
        btn.textContent = label;
    }
}

const fail = (msg, el) => { el.classList.add('invalid'); el.focus(); throw new Error(msg); };
document.querySelectorAll('.ops-box input, .ops-box select').forEach((el) =>
    el.addEventListener('input', () => el.classList.remove('invalid'))
);

materialForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runForm(materialForm, async () => {
        const nameEl = $('materialName');
        const stockEl = $('materialStock');
        const material_name = nameEl.value.trim();
        const current_stock = Number(stockEl.value);
        if (!material_name) fail('أدخل اسم المادة الخام', nameEl);
        if (stockEl.value === '' || !(current_stock >= 0)) fail('أدخل كمية صحيحة (0 أو أكبر)', stockEl);
        const body = { provider_id: pid(), material_name, unit: $('materialUnit').value, current_stock };
        if (!editing.material) return api('/forecast/materials', body);
        const min = $('materialMin').value;
        if (min !== '') body.min_stock = Number(min);
        return api(`/forecast/materials/${editing.material.material_id}`, body, 'PUT');
    });
});

recipeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runForm(recipeForm, async () => {
        const mealEl = $('recipeMealKey');
        const qtyEl = $('recipeQtyPerUnit');
        const meal_key = mealEl.value.trim();
        const material_id = Number(recipeMaterialSelect.value);
        const quantity_per_unit = Number(qtyEl.value);
        if (!meal_key) fail('أدخل اسم الوجبة', mealEl);
        if (!material_id) fail('اختر المادة الخام', recipeMaterialSelect);
        if (!(quantity_per_unit > 0)) fail('أدخل كمية استهلاك أكبر من صفر', qtyEl);
        return editing.recipe
            ? api(`/forecast/recipes/${material_id}`, { provider_id: pid(), meal_key, quantity_per_unit }, 'PUT')
            : api('/forecast/recipes', { provider_id: pid(), meal_key, material_id, quantity_per_unit });
    });
});

function updateSalesPreview() {
    const el = $('salesPreview');
    const prepared = Number($('preparedQty').value);
    const sold = Number($('soldQty').value);
    el.className = 'hint sales-preview';
    if ($('preparedQty').value === '' || $('soldQty').value === '') { el.textContent = ''; return; }
    if (sold > prepared) { el.textContent = 'المباع أكبر من المحضّر. راجع الأرقام'; el.classList.add('bad'); return; }
    const left = prepared - sold;
    const pct = prepared ? Math.round((left / prepared) * 100) : 0;
    el.textContent = left ? `الفائض اليوم: ${fmt(left)} وجبة (${pct}% من المحضّر)` : 'لا يوجد فائض اليوم';
    el.classList.add(pct > 20 ? 'warn' : 'good');
}
$('preparedQty').addEventListener('input', updateSalesPreview);
$('soldQty').addEventListener('input', updateSalesPreview);

salesForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runForm(salesForm, async () => {
        const mealEl = $('salesMealKey');
        const meal_key = mealEl.value.trim();
        const prepared_qty = Number($('preparedQty').value);
        const sold_qty = Number($('soldQty').value);
        if (!meal_key) fail('أدخل اسم الوجبة', mealEl);
        if (!salesDateInput.value) fail('اختر تاريخ البيع', salesDateInput);
        if (sold_qty > prepared_qty) fail('الكمية المباعة لا يمكن أن تتجاوز المحضّرة', $('soldQty'));
        const body = { provider_id: pid(), meal_key, sale_date: salesDateInput.value, prepared_qty, sold_qty };
        return api('/forecast/sales', body, editing.sales ? 'PUT' : 'POST');
    });
});

/* ---------- الحذف ---------- */
function confirmAction(text) {
    const dlg = $('confirmDialog');
    $('confirmText').textContent = text;
    dlg.returnValue = '';
    dlg.showModal();
    $('confirmNo').focus();
    return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true }));
}
$('confirmYes').addEventListener('click', () => $('confirmDialog').close('yes'));
$('confirmNo').addEventListener('click', () => $('confirmDialog').close());

async function removeItem(kind, item) {
    let path, question;
    if (kind === 'material') {
        const used = ops.recipes.filter((r) => materialIdOf(r) === item.material_id).length;
        question = `حذف المادة «${item.material_name}»؟` + (used ? ` سيُحذف معها ${used} من مكوّنات الوصفات.` : '');
        path = `/forecast/materials/${item.material_id}?provider_id=${pid()}${used ? '&cascade=1' : ''}`;
    } else if (kind === 'recipe') {
        question = `حذف «${item.material_name}» من وصفة «${item.meal_key}»؟`;
        path = `/forecast/recipes/${materialIdOf(item)}?provider_id=${pid()}&meal_key=${encodeURIComponent(item.meal_key)}`;
    } else {
        const date = String(item.sale_date).slice(0, 10);
        question = `حذف كل مبيعات «${item.meal_key}» بتاريخ ${date}؟ وستعود المواد المستهلكة إلى المخزون.`;
        path = `/forecast/sales?provider_id=${pid()}&meal_key=${encodeURIComponent(item.meal_key)}&sale_date=${date}`;
    }
    if (!(await confirmAction(question))) return;
    try {
        const data = await api(path, undefined, 'DELETE');
        toast(data.message || 'تم الحذف');
        await loadOperationalData();
    } catch (err) {
        toast(err.message, 'error');
    }
}

document.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const d = btn.dataset;
    if (btn.hasAttribute('data-close')) btn.closest('dialog').close();
    else if (d.add) openForm(d.add);
    else if (d.edit) openForm(d.edit, ops[d.edit === 'sales' ? 'sales' : `${d.edit}s`][d.i]);
    else if (d.del) removeItem(d.del, ops[d.del === 'sales' ? 'sales' : `${d.del}s`][d.i]);
    else if (d.stock) openForm('material', null, ops.materials[d.stock]);
    else if (d.topup) {
        const m = state.materials[d.topup];
        openForm('material', null, { material_name: m.name, unit: m.unit, quantity: m.recommended_purchase_qty || 1 });
    }
    else if (d.sale) openForm('sales', null, { meal_key: decodeURIComponent(d.sale) });
    else if (d.recipe) openForm('recipe', null, { meal_key: decodeURIComponent(d.recipe) });
    else if (d.tab) {
        document.querySelectorAll('.tab').forEach((t) => {
            t.classList.toggle('active', t === btn);
            t.setAttribute('aria-selected', t === btn);
            $(`panel-${t.dataset.tab}`).hidden = t !== btn;
        });
    }
});

document.querySelectorAll('.ops-search').forEach((el) =>
    el.addEventListener('input', () => (el.dataset.kind === 'sales' ? renderSales() : renderOps()))
);
refreshOpsBtn.addEventListener('click', loadOperationalData);
providerIdInput.addEventListener('change', loadOperationalData);

/* ---------- تحديد المزود المسجّل دخوله تلقائياً ---------- */
function parseJwtPayload(token) {
    try {
        const base64Url = token.split('.')[1];
        if (!base64Url) return null;
        const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
        const jsonPayload = decodeURIComponent(
            atob(base64)
                .split('')
                .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
                .join('')
        );
        return JSON.parse(jsonPayload);
    } catch (_) {
        return null;
    }
}

function getAuthenticatedProviderId() {
    const candidateKeys = ['user', 'currentUser', 'authUser', 'provider', 'restaurant'];

    for (const key of candidateKeys) {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        try {
            const obj = JSON.parse(raw);
            const id =
                obj.provider_id ??
                obj.restaurant_id ??
                obj.user_id ??
                obj.id ??
                obj?.user?.provider_id ??
                obj?.user?.restaurant_id ??
                obj?.user?.id;
            if (id && Number(id) > 0) return Number(id);
        } catch (_) {
            if (Number(raw) > 0) return Number(raw);
        }
    }

    const directId =
        localStorage.getItem('provider_id') ||
        localStorage.getItem('restaurant_id') ||
        localStorage.getItem('user_id');
    if (directId && Number(directId) > 0) return Number(directId);

        const token = localStorage.getItem('token') || localStorage.getItem('authToken');

    if (token) {
        const payload = parseJwtPayload(token);
        const tokenId = payload?.provider_id ?? payload?.restaurant_id ?? payload?.user_id ?? payload?.id;
        if (tokenId && Number(tokenId) > 0) return Number(tokenId);
    }

    return null;
}

function applyAuthenticatedProvider() {
    const id = getAuthenticatedProviderId();
    if (!id) return false;
    providerIdInput.value = id;
    providerIdInput.readOnly = true;
    providerIdInput.classList.add('locked');
    providerIdInput.title = 'تم تحديد رقم المزود تلقائياً من حسابك المسجّل';
    const hint = document.createElement('small');
    hint.className = 'hint';
    hint.textContent = 'تم تحديده تلقائياً من حسابك.';
    providerIdInput.closest('.form-group').appendChild(hint);
    state.providerId = id;
    return true;
}

/* ---------- التهيئة ---------- */
(function init() {
    const p = loadPrefs();
    if (p.providerId) providerIdInput.value = p.providerId;
    if (p.safety) safetyFactorInput.value = p.safety;
    if (p.theme) document.documentElement.dataset.theme = p.theme;
    applyAuthenticatedProvider();
    updateSafetyLabel();
    syncChips();
    loadOperationalData();
})();