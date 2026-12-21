const currentUser = JSON.parse(localStorage.getItem('user') || 'null');
const token = localStorage.getItem('token');

if (!token || !currentUser || currentUser.role !== 'admin') {
    alert('هذه الصفحة مخصصة لمدير المنصة فقط.');
    window.location.href = 'login.html';
}

const $ = id => document.getElementById(id);
$('adminWelcome').textContent = `مرحباً، ${currentUser.full_name}`;

const state = { pending: [], reports: [], users: [], meals: [], mealReports: [], orders: [], selected: new Set(), err: {} };
const CURRENCY = 'د.أ';

/* ---------- أدوات مساعدة ---------- */
// حماية من حقن HTML: كل نص قادم من المستخدمين يمر من هنا
function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// السماح فقط بروابط http/https لوثائق الترخيص والصور
function safeUrl(u) {
    try { const p = new URL(u, location.href); return ['http:', 'https:'].includes(p.protocol) ? p.href : ''; } catch { return ''; }
}
const truthy = v => v === true || v === 1 || v === '1';
const money = n => `${(Number(n) || 0).toFixed(2)} ${CURRENCY}`;
function fmtDate(d) {
    if (!d) return '-';
    const t = new Date(d);
    return isNaN(t) ? '-' : t.toLocaleString('ar-JO', { dateStyle: 'medium', timeStyle: 'short' });
}
const badge = (text, cls) => `<span class="badge ${cls}">${text}</span>`;
const kv = (label, html) => `<div class="info-item"><span>${label}</span><b>${html}</b></div>`;
const kvText = (label, text) => kv(label, esc(text || '-'));
const sameId = (a, b) => String(a) === String(b);
function userLink(id, text) {
    return id ? `<button type="button" class="btn btn-link p-0 fw-bold user-link" data-id="${esc(id)}">${esc(text || '-')}</button>` : esc(text || '-');
}

let alertTimer;
function showAlert(message, type = 'success') {
    const box = $('alertBox');
    box.className = `alert alert-${type}`;
    box.textContent = message;
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => box.classList.add('d-none'), 4000);
}

function confirmDialog({ title, body, okText = 'تأكيد', okClass = 'btn-success' }) {
    return new Promise(resolve => {
        const el = $('confirmModal');
        const modal = bootstrap.Modal.getOrCreateInstance(el);
        $('confirmTitle').textContent = title;
        $('confirmBody').textContent = body;
        const ok = $('confirmOk');
        ok.className = `btn ${okClass}`;
        ok.textContent = okText;
        let result = false;
        ok.onclick = () => { result = true; modal.hide(); };
        el.addEventListener('hidden.bs.modal', () => resolve(result), { once: true });
        modal.show();
    });
}

function editDialog({ title, fields, values }) {
    return new Promise(resolve => {
        const el = $('editModal'), modal = bootstrap.Modal.getOrCreateInstance(el), form = $('editForm');
        $('editTitle').textContent = title;
        $('editFields').innerHTML = fields.map(f => {
            const v = values[f.key] ?? '';
            if (f.type === 'checkbox') return `<div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" name="${f.key}" id="f_${f.key}" ${v ? 'checked' : ''}><label class="form-check-label" for="f_${f.key}">${f.label}</label></div>`;
            let input;
            if (f.type === 'select') input = `<select class="form-select" name="${f.key}">${f.options.map(([val, txt]) => `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select>`;
            else if (f.type === 'textarea') input = `<textarea class="form-control" name="${f.key}" rows="4">${esc(v)}</textarea>`;
            else input = `<input class="form-control" type="${f.type || 'text'}" name="${f.key}" value="${esc(v)}" ${f.type === 'number' ? 'min="0" max="100"' : ''}>`;
            return `<div class="mb-3"><label class="form-label small fw-bold">${f.label}</label>${input}</div>`;
        }).join('');
        let result = null;
        form.onsubmit = ev => {
            ev.preventDefault();
            const out = {};
            fields.forEach(f => {
                const i = form.elements[f.key];
                out[f.key] = f.type === 'checkbox' ? i.checked : f.type === 'number' ? Number(i.value) : i.value.trim();
            });
            const missing = fields.find(f => f.required && !out[f.key]);
            if (missing) return showAlert(`الحقل «${missing.label}» مطلوب.`, 'danger');
            result = out;
            modal.hide();
        };
        el.addEventListener('hidden.bs.modal', () => resolve(result), { once: true });
        modal.show();
    });
}

/* نافذة التفاصيل المشتركة (ملف المستخدم / الطلب / بلاغات العرض).
   أزرار الإجراءات تُغلق النافذة أولاً ثم تنفذ الدالة، لأن Bootstrap لا يدعم نافذتين مفتوحتين معاً. */
function openView({ title, body, actions = [] }) {
    $('viewTitle').textContent = title;
    $('viewBody').innerHTML = body;
    const footer = $('viewFooter');
    footer.innerHTML = '';
    actions.forEach(a => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `btn ${a.cls || 'btn-outline-secondary'}`;
        b.innerHTML = a.html;
        b.onclick = () => closeView().then(a.fn);
        footer.appendChild(b);
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn btn-light';
    close.setAttribute('data-bs-dismiss', 'modal');
    close.textContent = 'إغلاق';
    footer.appendChild(close);
    bootstrap.Modal.getOrCreateInstance($('viewModal')).show();
}
function closeView() {
    return new Promise(resolve => {
        const el = $('viewModal');
        if (!el.classList.contains('show')) return resolve();
        el.addEventListener('hidden.bs.modal', () => resolve(), { once: true });
        bootstrap.Modal.getOrCreateInstance(el).hide();
    });
}

function exportCSV(filename, headers, rows) {
    const line = r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',');
    const csv = '\ufeff' + [line(headers), ...rows.map(line)].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${filename}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
}

function emptyRow(cols, icon, text) {
    return `<tr><td colspan="${cols}" class="empty-state"><i class="bi ${icon}"></i>${text}</td></tr>`;
}
const emptyBlock = text => `<div class="empty-state py-4">${text}</div>`;

function formatRole(role) {
    const map = {
        admin: ['مدير', 'bg-dark'], restaurant: ['مطعم', 'bg-primary'],
        charity: ['جمعية خيرية', 'bg-info text-dark'], consumer: ['مستهلك', 'bg-secondary']
    };
    const [text, cls] = map[role] || [esc(role), 'bg-secondary'];
    return `<span class="badge ${cls}">${text}</span>`;
}

function pointsPill(p) {
    const n = Number(p) || 0;
    const cls = n >= 70 ? 'points-good' : n >= 40 ? 'points-mid' : 'points-low';
    return `<span class="points-pill ${cls}">${n}</span>`;
}

/* ---------- سجل النشاط (محلي في المتصفح) ---------- */
// uid اختياري: يربط الإجراء بمستخدم ليظهر في ملفه
function logAction(text, uid) {
    const log = JSON.parse(localStorage.getItem('adminLog') || '[]');
    log.unshift({ text, at: new Date().toISOString(), uid: uid ?? null });
    localStorage.setItem('adminLog', JSON.stringify(log.slice(0, 100)));
    renderLog();
}
function renderLog() {
    const log = JSON.parse(localStorage.getItem('adminLog') || '[]');
    $('logList').innerHTML = log.length
        ? log.map(l => `<div class="log-item"><span>${esc(l.text)}</span><time>${new Date(l.at).toLocaleString('ar-JO')}</time></div>`).join('')
        : '<div class="empty-state"><i class="bi bi-clock-history"></i>لا توجد إجراءات مسجلة بعد.</div>';
}

/* ---------- الإحصاءات ---------- */
async function loadStats() {
    const d = await apiRequest('/admin/stats');
    if (d.error) return;
    $('statRescued').textContent = d.total_rescued_meals;
    $('statCo2').textContent = d.co2_avoided_kg;
    $('statRestaurants').textContent = d.verified_restaurants;
    $('statCharities').textContent = d.verified_charities;
    $('statConsumers').textContent = d.total_consumers;
    $('statPending').textContent = d.pending_verifications;
    $('pendingCard').classList.toggle('calm', !Number(d.pending_verifications));
}

/* ---------- طلبات التوثيق ---------- */
async function loadPendingAccounts() {
    const rows = await apiRequest('/admin/pending-accounts');
    state.pending = Array.isArray(rows) ? rows : [];
    state.selected.clear();
    $('cntPending').textContent = state.pending.length;
    $('cntPending').classList.toggle('alert-count', state.pending.length > 0);
    renderPending();
}

function renderPending() {
    const q = $('pendingSearch').value.trim().toLowerCase();
    const role = $('pendingRole').value;
    const rows = state.pending.filter(a =>
        (!role || a.role === role) &&
        (!q || [a.full_name, a.email, a.phone, a.business_name, a.charity_name].join(' ').toLowerCase().includes(q)));

    if (!rows.length) {
        $('pendingTable').innerHTML = emptyRow(7, 'bi-check2-circle', state.pending.length ? 'لا نتائج مطابقة للبحث.' : 'لا توجد طلبات توثيق معلقة حالياً.');
        updateBulk();
        return;
    }

    $('pendingTable').innerHTML = rows.map(a => {
        const url = safeUrl(a.license_doc_url);
        const docLink = url ? `<div class="mt-1"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="small"><i class="bi bi-file-earmark-text"></i> عرض وثيقة الترخيص</a></div>` : '';
        const details = a.role === 'restaurant'
            ? `<small>العنوان: ${esc(a.address || '-')}</small>`
            : `<small>رقم الترخيص: ${esc(a.license_number || '-')}</small>${docLink}`;
        const name = a.role === 'restaurant' ? a.business_name : a.charity_name;
        return `
        <tr>
            <td><input type="checkbox" class="form-check-input row-check" data-id="${esc(a.user_id)}" ${state.selected.has(String(a.user_id)) ? 'checked' : ''} aria-label="تحديد"></td>
            <td>${formatRole(a.role)}</td>
            <td>${userLink(a.user_id, name)}</td>
            <td>${esc(a.full_name)}</td>
            <td><div>${esc(a.email)}</div><small class="text-muted">${esc(a.phone)}</small>
                <button class="btn btn-link btn-sm p-0 ms-1 copy-btn" data-copy="${esc(a.email)}" title="نسخ البريد"><i class="bi bi-clipboard"></i></button></td>
            <td>${details}</td>
            <td><div class="d-flex gap-1">
                <button class="btn btn-success btn-sm verify-btn" data-id="${esc(a.user_id)}" data-role="${esc(a.role)}" data-name="${esc(name || a.full_name)}"><i class="bi bi-check-lg"></i> توثيق</button>
                <button class="btn btn-outline-danger btn-sm reject-btn" data-id="${esc(a.user_id)}" data-name="${esc(name || a.full_name)}"><i class="bi bi-x-lg"></i> رفض</button>
                <button class="btn btn-outline-secondary btn-sm edit-user-btn" data-id="${esc(a.user_id)}" title="تعديل"><i class="bi bi-pencil"></i></button>
            </div></td>
        </tr>`;
    }).join('');
    updateBulk();
}

function updateBulk() {
    $('bulkCount').textContent = state.selected.size;
    $('bulkBar').classList.toggle('show', state.selected.size > 0);
}

async function verifyAccount(id, name) {
    if (!await confirmDialog({ title: 'توثيق الحساب', body: `سيتم توثيق وتفعيل «${name}». هل أنت متأكد؟` })) return;
    const d = await apiRequest(`/admin/verify/${id}`, 'PUT');
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`توثيق: ${name}`, id);
    showAlert(d.message, 'success');
    loadAll();
}

async function rejectAccount(id, name) {
    if (!await confirmDialog({ title: 'رفض الحساب', body: `سيتم رفض وحذف حساب «${name}» نهائياً.`, okText: 'رفض وحذف', okClass: 'btn-danger' })) return;
    const d = await apiRequest(`/admin/reject/${id}`, 'DELETE');
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`رفض وحذف: ${name}`, id);
    showAlert(d.message, 'warning');
    loadAll();
}

async function bulkVerify() {
    const ids = [...state.selected];
    if (!await confirmDialog({ title: 'توثيق جماعي', body: `سيتم توثيق ${ids.length} حساب. هل تريد المتابعة؟` })) return;
    let ok = 0;
    for (const id of ids) {
        const d = await apiRequest(`/admin/verify/${id}`, 'PUT');
        if (!d.error) { ok++; logAction('توثيق ضمن عملية جماعية', id); }
    }
    logAction(`توثيق جماعي: ${ok} من ${ids.length}`);
    showAlert(`تم توثيق ${ok} من ${ids.length} حساب.`, ok === ids.length ? 'success' : 'warning');
    loadAll();
}

/* ---------- الوجبات والعروض ---------- */
const MEAL_STATUS = {
    available: ['متاحة', 'bg-success'], reserved: ['محجوزة', 'bg-primary'], sold: ['مباعة', 'bg-secondary'],
    expired: ['منتهية', 'bg-dark'], suspended: ['موقوفة', 'bg-warning text-dark'], deleted: ['محذوفة', 'bg-danger']
};

// توحيد أسماء الحقول القادمة من الخادم
const normMeal = m => ({
    ...m,
    meal_name: m.meal_name || m.title || m.name,
    business_name: m.business_name || m.restaurant_name,
    restaurant_id: m.restaurant_id ?? m.user_id,
    discounted_price: m.discounted_price ?? m.discount_price
});

function mealState(m) {
    if (m.status === 'deleted') return 'deleted';
    if (truthy(m.is_suspended) || m.status === 'suspended') return 'suspended';
    const exp = m.expires_at ? new Date(m.expires_at) : null;
    if (m.status === 'available' && exp && exp < new Date()) return 'expired';
    return m.status;
}
function mealBadge(s) {
    const [text, cls] = MEAL_STATUS[s] || [esc(s || '-'), 'bg-secondary'];
    return badge(text, cls);
}
const mealReportsFor = id => state.mealReports.filter(r => sameId(r.meal_id, id));
const openMealReports = m => state.mealReports.length
    ? mealReportsFor(m.meal_id).filter(r => r.status === 'pending' || r.report_status === 'pending').length
    : Number(m.reports_count) || 0;

function mealThumb(m) {
    const url = safeUrl(m.image_url);
    return url
        ? `<img class="meal-thumb" src="${esc(url)}" alt="" loading="lazy">`
        : '<span class="meal-thumb meal-thumb-empty"><i class="bi bi-image"></i></span>';
}

async function loadMeals() {
    const rows = await apiRequest('/admin/meals');
    state.err.meals = Array.isArray(rows) ? '' : (rows && rows.error) || '';
    state.meals = Array.isArray(rows) ? rows.map(normMeal) : [];
    $('cntMeals').textContent = state.meals.length;
    renderMeals();
}
async function loadMealReports() {
    const rows = await apiRequest('/admin/meal-reports');
    state.mealReports = Array.isArray(rows) ? rows : [];
    renderMeals();
}

function renderMeals() {
    const q = $('mealSearch').value.trim().toLowerCase();
    const st = $('mealStatus').value, onlyReported = $('mealReported').checked;
    $('dotMeals').classList.toggle('d-none', !state.meals.some(m => openMealReports(m) > 0));

    const rows = state.meals.filter(m =>
        (!st || mealState(m) === st) &&
        (!onlyReported || openMealReports(m) > 0) &&
        (!q || [m.meal_name, m.business_name].join(' ').toLowerCase().includes(q)));

    if (!rows.length) {
        const text = state.err.meals ? `تعذر تحميل الوجبات: ${esc(state.err.meals)}` : state.meals.length ? 'لا نتائج مطابقة.' : 'لا توجد وجبات منشورة حالياً.';
        $('mealsTable').innerHTML = emptyRow(8, 'bi-basket', text);
        return;
    }

    $('mealsTable').innerHTML = rows.map(m => {
        const s = mealState(m);
        const orig = Number(m.original_price) || 0, disc = Number(m.discounted_price) || 0;
        const off = orig > 0 && disc < orig ? Math.round((1 - disc / orig) * 100) : 0;
        const exp = m.expires_at ? new Date(m.expires_at) : null;
        const reports = openMealReports(m);
        const gone = s === 'deleted';
        return `
        <tr>
            <td><div class="meal-cell">${mealThumb(m)}<span class="fw-bold">${esc(m.meal_name || '-')}</span></div></td>
            <td>${userLink(m.restaurant_id, m.business_name)}</td>
            <td>${off ? `<span class="price-old">${money(orig)}</span>` : ''}<span class="price-new">${money(disc || orig)}</span>${off ? `<span class="price-off">-${off}%</span>` : ''}</td>
            <td>${esc(m.quantity ?? '-')}</td>
            <td class="${exp && exp < new Date() ? 'text-expired' : ''}">${fmtDate(m.expires_at)}</td>
            <td>${mealBadge(s)}</td>
            <td>${reports ? `<button type="button" class="report-chip meal-review-btn" data-id="${esc(m.meal_id)}" title="مراجعة البلاغات"><i class="bi bi-flag-fill"></i> ${reports}</button>` : '<span class="text-muted">-</span>'}</td>
            <td>${gone ? '<span class="text-muted small">-</span>' : `<div class="d-flex gap-1">
                <button class="btn btn-sm ${s === 'suspended' ? 'btn-outline-success' : 'btn-outline-warning'} meal-suspend-btn" data-id="${esc(m.meal_id)}" data-suspend="${s === 'suspended' ? 0 : 1}" data-name="${esc(m.meal_name)}" title="${s === 'suspended' ? 'إعادة تفعيل' : 'إيقاف'}"><i class="bi ${s === 'suspended' ? 'bi-play-circle' : 'bi-slash-circle'}"></i></button>
                <button class="btn btn-sm btn-outline-danger meal-del-btn" data-id="${esc(m.meal_id)}" data-name="${esc(m.meal_name)}" title="حذف"><i class="bi bi-trash"></i></button>
            </div>`}</td>
        </tr>`;
    }).join('');
}

async function toggleMeal(id, suspend, name) {
    const verb = suspend ? 'إيقاف' : 'تفعيل';
    if (!await confirmDialog({ title: `${verb} العرض`, body: `هل تريد ${verb} عرض «${name}»؟`, okText: verb, okClass: suspend ? 'btn-danger' : 'btn-success' })) return;
    // يتطلب مسار PUT /admin/meals/:id/suspend في الخادم (يستقبل { suspended: true|false })
    const d = await apiRequest(`/admin/meals/${id}/suspend`, 'PUT', { suspended: !!suspend });
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`${verb} العرض: ${name}`);
    showAlert(d.message || `تم ${verb} العرض.`, 'success');
    loadMeals();
}

async function deleteMeal(id, name) {
    if (!await confirmDialog({ title: 'حذف العرض', body: `سيتم حذف عرض «${name}» لأنه مخالف. هل أنت متأكد؟`, okText: 'حذف', okClass: 'btn-danger' })) return;
    // يتطلب مسار DELETE /admin/meals/:id في الخادم
    const d = await apiRequest(`/admin/meals/${id}`, 'DELETE');
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`حذف العرض: ${name}`);
    showAlert(d.message || 'تم حذف العرض.', 'warning');
    loadAll();
}

function reviewMeal(id) {
    const m = state.meals.find(x => sameId(x.meal_id, id));
    if (!m) return;
    const reports = mealReportsFor(id);
    const s = mealState(m);
    const list = reports.length ? reports.map(r => {
        const open = r.status === 'pending' || r.report_status === 'pending';
        return `<div class="log-item">
            <div>
                <div class="fw-bold">${esc(r.reporter_name || 'مستخدم')} <small class="text-muted fw-normal">${esc(r.reporter_phone || '')}</small></div>
                <div>${esc(r.reason || r.comment || '-')}</div>
                <time>${fmtDate(r.created_at)}</time>
            </div>
            <div class="text-nowrap">${open
                ? `<button class="btn btn-outline-secondary btn-sm close-mreport-btn" data-id="${esc(r.report_id)}" data-meal="${esc(id)}">إغلاق البلاغ</button>`
                : badge('تمت المعالجة', 'bg-success')}</div>
        </div>`;
    }).join('') : emptyBlock('لا توجد بلاغات على هذا العرض.');

    const actions = [];
    if (s !== 'deleted') {
        const suspended = s === 'suspended';
        actions.push({ html: `<i class="bi ${suspended ? 'bi-play-circle' : 'bi-slash-circle'}"></i> ${suspended ? 'إعادة تفعيل العرض' : 'إيقاف العرض'}`, cls: suspended ? 'btn-outline-success' : 'btn-outline-warning', fn: () => toggleMeal(id, suspended ? 0 : 1, m.meal_name) });
        actions.push({ html: '<i class="bi bi-trash"></i> حذف العرض', cls: 'btn-outline-danger', fn: () => deleteMeal(id, m.meal_name) });
    }
    openView({
        title: `بلاغات العرض: ${m.meal_name || ''}`,
        body: `<div class="meal-cell mb-3">${mealThumb(m)}<div><div class="fw-bold">${esc(m.meal_name)}</div><small class="text-muted">${esc(m.business_name || '-')} · ${mealBadge(s)}</small></div></div>
               <div class="detail-list">${list}</div>`,
        actions
    });
}

async function closeMealReport(reportId, mealId) {
    // يتطلب مسار PUT /admin/meal-reports/:id/resolve في الخادم
    const d = await apiRequest(`/admin/meal-reports/${reportId}/resolve`, 'PUT');
    if (d.error) return showAlert(d.error, 'danger');
    logAction('إغلاق بلاغ على عرض');
    showAlert(d.message || 'تم إغلاق البلاغ.', 'success');
    await loadMealReports();
    reviewMeal(mealId);
}

/* ---------- الطلبات والحجوزات ---------- */
const ORDER_STEPS = [
    ['created', 'إنشاء الطلب'], ['confirmed', 'تأكيد المطعم'], ['preparing', 'تجهيز الوجبة'],
    ['picked_up', 'الاستلام'], ['completed', 'إكمال الطلب']
];
const ORDER_ALIAS = { pending: 'created', new: 'created', accepted: 'confirmed', ready: 'preparing', received: 'picked_up', delivered: 'completed', canceled: 'cancelled', dispute: 'disputed' };
const ORDER_BADGE = {
    created: ['جديد', 'bg-secondary'], confirmed: ['مؤكد', 'bg-info text-dark'], preparing: ['قيد التجهيز', 'bg-primary'],
    picked_up: ['تم الاستلام', 'bg-primary'], completed: ['مكتمل', 'bg-success'], cancelled: ['ملغي', 'bg-dark'], disputed: ['نزاع', 'bg-danger']
};
const normStatus = s => { const x = String(s || '').toLowerCase(); return ORDER_ALIAS[x] || x; };
const orderStatus = o => normStatus(o.status);
const isBadEnd = s => s === 'cancelled' || s === 'disputed';
const orderNo = o => o.order_number || `#${o.order_id}`;
function orderBadge(s) {
    const [text, cls] = ORDER_BADGE[s] || [esc(s || '-'), 'bg-secondary'];
    return badge(text, cls);
}
// آخر مرحلة وصل إليها الطلب (للمُلغى/المتنازع عليه نعتمد على timeline إن وُجد)
function orderReached(o) {
    const s = orderStatus(o);
    const i = ORDER_STEPS.findIndex(x => x[0] === s);
    if (i >= 0) return i;
    const tl = Array.isArray(o.timeline) ? o.timeline.map(t => normStatus(t.status)) : [];
    return Math.max(-1, ...tl.map(t => ORDER_STEPS.findIndex(x => x[0] === t)));
}

async function loadOrders() {
    const rows = await apiRequest('/admin/orders');
    state.err.orders = Array.isArray(rows) ? '' : (rows && rows.error) || '';
    state.orders = Array.isArray(rows) ? rows : [];
    $('cntOrders').textContent = state.orders.length;
    renderOrders();
}

function renderPipeline() {
    const cur = $('orderStatus').value;
    const count = key => state.orders.filter(o => orderStatus(o) === key).length;
    const chips = [...ORDER_STEPS.map(([k, t]) => [k, t, '']), ['cancelled', 'ملغي', ''], ['disputed', 'نزاع', 'danger']];
    $('orderPipeline').innerHTML = chips.map(([k, t, cls]) =>
        `<button type="button" class="pipe-chip ${cls} ${cur === k ? 'active' : ''}" data-status="${k}">${t}<b>${count(k)}</b></button>`).join('');
}

function renderOrders() {
    const q = $('orderSearch').value.trim().toLowerCase().replace(/^#/, '');
    const st = $('orderStatus').value;
    renderPipeline();
    $('dotOrders').classList.toggle('d-none', !state.orders.some(o => orderStatus(o) === 'disputed'));

    const rows = state.orders.filter(o =>
        (!st || orderStatus(o) === st) &&
        (!q || [o.order_number, o.order_id, o.customer_name, o.restaurant_name, o.meal_name].join(' ').toLowerCase().includes(q)));

    if (!rows.length) {
        const text = state.err.orders ? `تعذر تحميل الطلبات: ${esc(state.err.orders)}` : state.orders.length ? 'لا نتائج مطابقة.' : 'لا توجد طلبات حتى الآن.';
        $('ordersTable').innerHTML = emptyRow(8, 'bi-receipt', text);
        return;
    }
    $('ordersTable').innerHTML = rows.map(o => {
        const s = orderStatus(o);
        const pct = Math.max(0, (orderReached(o) + 1) / ORDER_STEPS.length * 100);
        return `
        <tr>
            <td><button type="button" class="btn btn-link p-0 fw-bold order-view-btn" data-id="${esc(o.order_id)}">${esc(orderNo(o))}</button></td>
            <td>${esc(o.meal_name || '-')}${o.quantity ? ` <small class="text-muted">× ${esc(o.quantity)}</small>` : ''}</td>
            <td>${userLink(o.restaurant_id, o.restaurant_name)}</td>
            <td>${userLink(o.customer_id, o.customer_name)}</td>
            <td class="text-nowrap">${money(o.total_price)}</td>
            <td>${orderBadge(s)}<div class="mini-progress ${isBadEnd(s) ? 'bad' : ''}"><span style="width:${isBadEnd(s) ? 100 : pct}%"></span></div></td>
            <td class="text-nowrap">${fmtDate(o.created_at)}</td>
            <td><button class="btn btn-outline-secondary btn-sm order-view-btn" data-id="${esc(o.order_id)}"><i class="bi bi-eye"></i> التفاصيل</button></td>
        </tr>`;
    }).join('');
}

function stepperHtml(o) {
    const s = orderStatus(o), reached = orderReached(o), bad = isBadEnd(s);
    const steps = ORDER_STEPS.map(([, label], i) => {
        const done = i <= reached;
        return `<div class="step ${done ? 'done' : ''} ${!bad && i === reached ? 'current' : ''}"><div class="dot">${done ? '<i class="bi bi-check-lg"></i>' : i + 1}</div>${label}</div>`;
    });
    if (bad) steps.push(`<div class="step bad"><div class="dot"><i class="bi bi-x-lg"></i></div>${s === 'cancelled' ? 'ملغي' : 'نزاع'}</div>`);
    return `<div class="stepper">${steps.join('')}</div>`;
}

async function openOrderDetails(id) {
    const base = state.orders.find(x => sameId(x.order_id, id)) || { order_id: id };
    openView({ title: `الطلب ${orderNo(base)}`, body: emptyBlock('جاري تحميل التفاصيل...') });
    // مسار اختياري GET /admin/orders/:id لإرجاع timeline وبنود الطلب؛ إن لم يوجد نكتفي ببيانات القائمة
    const d = await apiRequest(`/admin/orders/${id}`);
    const o = d && !d.error && !Array.isArray(d) ? { ...base, ...d } : base;
    const s = orderStatus(o);
    const reason = o.dispute_reason || o.cancel_reason;
    const items = Array.isArray(o.items) && o.items.length
        ? o.items.map(i => `<div class="log-item"><span>${esc(i.meal_name || i.name)} × ${esc(i.quantity ?? 1)}</span><b>${money(i.price ?? i.total_price)}</b></div>`).join('')
        : `<div class="log-item"><span>${esc(o.meal_name || '-')} × ${esc(o.quantity ?? 1)}</span><b>${money(o.total_price)}</b></div>`;
    const timeline = Array.isArray(o.timeline) && o.timeline.length
        ? o.timeline.map(t => `<div class="log-item"><span>${orderBadge(normStatus(t.status))}${t.note ? ` ${esc(t.note)}` : ''}</span><time>${fmtDate(t.at || t.created_at)}</time></div>`).join('')
        : `<div class="log-item"><span>إنشاء الطلب</span><time>${fmtDate(o.created_at)}</time></div>${o.updated_at ? `<div class="log-item"><span>آخر تحديث</span><time>${fmtDate(o.updated_at)}</time></div>` : ''}`;

    const body = `
        ${stepperHtml(o)}
        ${isBadEnd(s) && reason ? `<div class="reason-box"><b>${s === 'cancelled' ? 'سبب الإلغاء' : 'سبب النزاع'}:</b> ${esc(reason)}</div>` : ''}
        <div class="info-grid">
            ${kv('المرحلة الحالية', orderBadge(s))}
            ${kvText('تاريخ الإنشاء', fmtDate(o.created_at))}
            ${kv('المطعم', userLink(o.restaurant_id, o.restaurant_name) + (o.restaurant_phone ? `<br><small class="text-muted">${esc(o.restaurant_phone)}</small>` : ''))}
            ${kv(o.customer_role === 'charity' ? 'الجمعية' : 'العميل', userLink(o.customer_id, o.customer_name) + (o.customer_phone ? `<br><small class="text-muted">${esc(o.customer_phone)}</small>` : ''))}
            ${o.note ? kvText('ملاحظة الطلب', o.note) : ''}
        </div>
        <div class="info-section">محتوى الطلب</div><div class="detail-list">${items}</div>
        <div class="info-section">مسار الطلب</div><div class="detail-list">${timeline}</div>`;

    const actions = [];
    if (s !== 'completed' && s !== 'cancelled') {
        if (s === 'disputed') actions.push({ html: '<i class="bi bi-check-lg"></i> إكمال الطلب', cls: 'btn-success', fn: () => setOrderStatus(id, 'completed', orderNo(o)) });
        actions.push({ html: '<i class="bi bi-x-lg"></i> إلغاء الطلب', cls: 'btn-outline-danger', fn: () => setOrderStatus(id, 'cancelled', orderNo(o)) });
    }
    openView({ title: `الطلب ${orderNo(o)}`, body, actions });
}

async function setOrderStatus(id, status, label) {
    const cancel = status === 'cancelled';
    if (!await confirmDialog({
        title: cancel ? 'إلغاء الطلب' : 'إكمال الطلب',
        body: cancel ? `سيتم إلغاء الطلب ${label}.` : `سيتم اعتبار الطلب ${label} مكتملاً وإغلاق النزاع.`,
        okText: cancel ? 'إلغاء الطلب' : 'إكمال', okClass: cancel ? 'btn-danger' : 'btn-success'
    })) return;
    // يتطلب مسار PUT /admin/orders/:id/status في الخادم (يستقبل { status })
    const d = await apiRequest(`/admin/orders/${id}/status`, 'PUT', { status });
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`${cancel ? 'إلغاء' : 'إكمال'} الطلب ${label} (إجراء إداري)`);
    showAlert(d.message || 'تم تحديث الطلب.', 'success');
    loadOrders();
}

/* ---------- البلاغات ---------- */
async function loadReports() {
    const rows = await apiRequest('/reviews/reports');
    state.reports = Array.isArray(rows) ? rows : [];
    const open = state.reports.filter(r => r.report_status === 'pending').length;
    $('cntReports').textContent = open;
    $('cntReports').classList.toggle('alert-count', open > 0);
    renderReports();
}

function renderReports() {
    const q = $('reportSearch').value.trim().toLowerCase();
    const st = $('reportStatus').value;
    const rows = state.reports.filter(r =>
        (!st || (st === 'pending') === (r.report_status === 'pending')) &&
        (!q || [r.business_name, r.reporter_name, r.comment].join(' ').toLowerCase().includes(q)));

    if (!rows.length) {
        $('reportsTable').innerHTML = emptyRow(6, 'bi-shield-check', state.reports.length ? 'لا نتائج مطابقة.' : 'لا توجد بلاغات سلامة غذاء حالياً.');
        return;
    }
    $('reportsTable').innerHTML = rows.map(r => {
        const isOpen = r.report_status === 'pending';
        return `
        <tr>
            <td class="fw-bold">${esc(r.business_name)}</td>
            <td><div>${esc(r.reporter_name)}</div><small class="text-muted">${esc(r.reporter_phone)}</small></td>
            <td style="max-width:280px">${esc(r.comment)}</td>
            <td>${pointsPill(r.compliance_points)}</td>
            <td>${isOpen ? '<span class="badge bg-danger">قيد المراجعة</span>' : '<span class="badge bg-success">تمت المعالجة</span>'}</td>
            <td><div class="d-flex gap-1 flex-wrap">
                ${isOpen ? `<button class="btn btn-outline-danger btn-sm resolve-btn" data-id="${esc(r.review_id)}" data-deduct="10" data-name="${esc(r.business_name)}">خصم 10 نقاط وإغلاق</button>
                <button class="btn btn-outline-secondary btn-sm resolve-btn" data-id="${esc(r.review_id)}" data-deduct="0" data-name="${esc(r.business_name)}">إغلاق بدون خصم</button>` : ''}
                <button class="btn btn-outline-secondary btn-sm edit-report-btn" data-id="${esc(r.review_id)}" title="تعديل"><i class="bi bi-pencil"></i></button>
                <button class="btn btn-outline-danger btn-sm del-report-btn" data-id="${esc(r.review_id)}" data-name="${esc(r.business_name)}" title="حذف"><i class="bi bi-trash"></i></button>
            </div></td>
        </tr>`;
    }).join('');
}

async function resolveReport(id, deduct, name) {
    const body = deduct ? `سيتم خصم ${deduct} نقاط من «${name}» وإغلاق البلاغ.` : `سيتم إغلاق البلاغ ضد «${name}» بدون خصم.`;
    if (!await confirmDialog({ title: 'معالجة البلاغ', body, okClass: deduct ? 'btn-danger' : 'btn-secondary' })) return;
    const d = await apiRequest(`/reviews/reports/${id}/resolve`, 'PUT', { deduct_points: deduct });
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`معالجة بلاغ ضد ${name} (خصم ${deduct})`);
    showAlert(d.message, 'success');
    loadAll();
}

/* ---------- المستخدمون ---------- */
const isSuspended = u => u.is_active === 0 || u.is_active === false || u.is_active === '0';
function userStatusBadge(u) {
    return isSuspended(u) ? '<span class="badge bg-danger">موقوف</span>'
        : u.is_verified ? '<span class="badge bg-success">موثق</span>'
        : '<span class="badge bg-warning text-dark">بانتظار التوثيق</span>';
}

async function loadUsers() {
    const rows = await apiRequest('/admin/users');
    state.users = Array.isArray(rows) ? rows : [];
    $('cntUsers').textContent = state.users.length;
    renderUsers();
}

function renderUsers() {
    const q = $('userSearch').value.trim().toLowerCase();
    const role = $('userRole').value, st = $('userState').value;
    const rows = state.users.filter(u =>
        (!role || u.role === role) &&
        (!st || (st === 'suspended' ? isSuspended(u) : st === 'verified' ? !!u.is_verified : !u.is_verified)) &&
        (!q || [u.full_name, u.email].join(' ').toLowerCase().includes(q)));

    if (!rows.length) {
        $('usersTable').innerHTML = emptyRow(7, 'bi-people', 'لا يوجد مستخدمون مطابقون.');
        return;
    }
    $('usersTable').innerHTML = rows.map(u => {
        const sus = isSuspended(u);
        const btn = (cls, ico, title, attrs) => `<button class="btn btn-sm ${cls}" title="${title}" ${attrs}><i class="bi ${ico}"></i></button>`;
        const isAdmin = u.role === 'admin';
        const action = `<div class="d-flex gap-1">
            ${btn('btn-outline-primary user-link', 'bi-person-vcard', 'ملف المستخدم', `data-id="${esc(u.user_id)}"`)}
            ${btn('btn-outline-secondary edit-user-btn', 'bi-pencil', 'تعديل', `data-id="${esc(u.user_id)}"`)}
            ${isAdmin ? '' : btn(sus ? 'btn-outline-success status-btn' : 'btn-outline-warning status-btn', sus ? 'bi-play-circle' : 'bi-slash-circle', sus ? 'تفعيل' : 'إيقاف', `data-id="${esc(u.user_id)}" data-suspend="${sus ? 0 : 1}" data-name="${esc(u.full_name)}"`)}
            ${isAdmin ? '' : btn('btn-outline-danger del-user-btn', 'bi-trash', 'حذف', `data-id="${esc(u.user_id)}" data-name="${esc(u.full_name)}"`)}
        </div>`;
        return `<tr>
            <td>#${esc(u.user_id)}</td><td>${userLink(u.user_id, u.full_name)}</td><td>${esc(u.email)}</td>
            <td>${formatRole(u.role)}</td><td>${userStatusBadge(u)}</td><td>${pointsPill(u.compliance_points)}</td><td>${action}</td></tr>`;
    }).join('');
}

async function toggleUser(id, suspend, name) {
    const verb = suspend ? 'إيقاف' : 'تفعيل';
    if (!await confirmDialog({ title: `${verb} الحساب`, body: `هل تريد ${verb} حساب «${name}»؟`, okText: verb, okClass: suspend ? 'btn-danger' : 'btn-success' })) return;
    // يتطلب مسار PUT /admin/users/:id/status في الخادم (يستقبل { suspended: true|false })
    const d = await apiRequest(`/admin/users/${id}/status`, 'PUT', { suspended: !!suspend });
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`${verb} الحساب: ${name}`, id);
    showAlert(d.message || `تم ${verb} الحساب.`, 'success');
    loadUsers();
}

/* ---------- ملف المستخدم ---------- */
async function openUserDetails(id) {
    const local = { ...(state.users.find(x => sameId(x.user_id, id)) || {}), ...(state.pending.find(x => sameId(x.user_id, id)) || {}) };
    openView({ title: `ملف المستخدم${local.full_name ? `: ${local.full_name}` : ''}`, body: emptyBlock('جاري تحميل الملف...') });

    // يتطلب مسار GET /admin/users/:id/details في الخادم، ويُرجع:
    // { user, profile, orders[], reviews[], reports[], violations[], actions[] }
    const d = await apiRequest(`/admin/users/${id}/details`);
    const failed = !d || d.error;
    const u = { ...local, ...(failed ? {} : d.user || {}), ...(failed ? {} : d.profile || {}) };
    if (!u.user_id) {
        $('viewBody').innerHTML = emptyBlock(`تعذر تحميل بيانات المستخدم${failed && d && d.error ? `: ${esc(d.error)}` : '.'}`);
        return;
    }
    const arr = k => (!failed && Array.isArray(d[k])) ? d[k] : [];
    const orders = arr('orders'), reviews = arr('reviews'), reports = arr('reports'), violations = arr('violations');
    const localActs = JSON.parse(localStorage.getItem('adminLog') || '[]').filter(l => l.uid != null && sameId(l.uid, id))
        .map(l => ({ text: l.text, at: l.at, by: currentUser.full_name }));
    const actions = [...arr('actions').map(a => ({ text: a.text || a.action, at: a.created_at || a.at, by: a.admin_name })), ...localActs]
        .sort((a, b) => new Date(b.at) - new Date(a.at));

    const licUrl = safeUrl(u.license_doc_url);
    const business = u.role === 'restaurant'
        ? kvText('اسم المطعم', u.business_name) + kvText('العنوان', u.address)
        : u.role === 'charity'
        ? kvText('اسم الجمعية', u.charity_name) + kvText('رقم الترخيص', u.license_number) +
          (licUrl ? kv('وثيقة الترخيص', `<a href="${esc(licUrl)}" target="_blank" rel="noopener noreferrer">عرض الوثيقة</a>`) : '')
        : '';

    const info = `
        <div class="info-grid">
            ${kvText('الاسم الكامل', u.full_name)}
            ${kvText('البريد الإلكتروني', u.email)}
            ${kvText('الهاتف', u.phone)}
            ${kv('الدور', formatRole(u.role))}
            ${kv('حالة الحساب', userStatusBadge(u))}
            ${kv('حالة التوثيق', u.is_verified ? badge('موثق', 'bg-success') : badge('غير موثق', 'bg-warning text-dark'))}
            ${kvText('تاريخ التسجيل', fmtDate(u.created_at))}
            ${kvText('آخر تسجيل دخول', fmtDate(u.last_login))}
            ${kv('نقاط الالتزام', pointsPill(u.compliance_points))}
        </div>
        ${business ? `<div class="info-section">معلومات النشاط التجاري</div><div class="info-grid">${business}</div>` : ''}`;

    const counterpart = o => u.role === 'restaurant' ? (o.customer_name || o.restaurant_name) : (o.restaurant_name || o.customer_name);
    const ordersHtml = orders.length ? `<div class="table-responsive"><table class="table table-sm align-middle mb-0">
        <thead><tr><th>الطلب</th><th>الوجبة</th><th>الطرف الآخر</th><th>المرحلة</th><th>المبلغ</th><th>التاريخ</th></tr></thead><tbody>
        ${orders.map(o => `<tr>
            <td><button type="button" class="btn btn-link btn-sm p-0 order-view-btn" data-id="${esc(o.order_id)}">${esc(orderNo(o))}</button></td>
            <td>${esc(o.meal_name || '-')}</td><td>${esc(counterpart(o) || '-')}</td><td>${orderBadge(orderStatus(o))}</td>
            <td class="text-nowrap">${money(o.total_price)}</td><td class="text-nowrap">${fmtDate(o.created_at)}</td></tr>`).join('')}
        </tbody></table></div>` : emptyBlock('لا يوجد سجل طلبات.');

    const feedback = [
        ...reviews.map(r => ({ kind: badge('تقييم', 'bg-info text-dark'), text: `${r.rating != null ? `${'★'.repeat(Number(r.rating) || 0)} (${esc(r.rating)}/5) ` : ''}${esc(r.comment || '')}`, by: r.reviewer_name || r.reporter_name, at: r.created_at })),
        ...reports.map(r => ({ kind: badge('بلاغ', 'bg-danger'), text: `${esc(r.comment || r.reason || '')} ${r.report_status === 'pending' ? badge('قيد المراجعة', 'bg-warning text-dark') : badge('تمت المعالجة', 'bg-success')}`, by: r.reporter_name || r.reviewer_name, at: r.created_at }))
    ].sort((a, b) => new Date(b.at) - new Date(a.at));
    const feedbackHtml = feedback.length
        ? `<div class="detail-list">${feedback.map(f => `<div class="log-item"><div>${f.kind} ${f.text}${f.by ? `<div><small class="text-muted">من: ${esc(f.by)}</small></div>` : ''}</div><time>${fmtDate(f.at)}</time></div>`).join('')}</div>`
        : emptyBlock('لا توجد تقييمات أو بلاغات.');

    const violationsHtml = violations.length
        ? `<div class="detail-list">${violations.map(v => `<div class="log-item"><div>${esc(v.description || v.reason || v.type || '-')}${v.points_deducted ? ` <span class="points-pill points-low">-${esc(v.points_deducted)}</span>` : ''}</div><time>${fmtDate(v.created_at)}</time></div>`).join('')}</div>`
        : emptyBlock('لا توجد مخالفات مسجلة.');

    const actionsHtml = actions.length
        ? `<div class="detail-list">${actions.map(a => `<div class="log-item"><div>${esc(a.text)}${a.by ? ` <small class="text-muted">— ${esc(a.by)}</small>` : ''}</div><time>${fmtDate(a.at)}</time></div>`).join('')}</div>`
        : emptyBlock('لا توجد إجراءات إدارية مسجلة بحق هذا المستخدم.');

    const tabs = [
        ['info', 'المعلومات', info],
        ['orders', `الطلبات <span class="tab-count">${orders.length}</span>`, ordersHtml],
        ['fb', `التقييمات والبلاغات <span class="tab-count">${feedback.length}</span>`, feedbackHtml],
        ['viol', `المخالفات <span class="tab-count">${violations.length}</span>`, violationsHtml],
        ['acts', `الإجراءات الإدارية <span class="tab-count">${actions.length}</span>`, actionsHtml]
    ];
    const body = `
        ${failed ? `<div class="alert alert-warning py-2 small">تعذر تحميل السجل الكامل (${esc((d && d.error) || 'غير معروف')}). تُعرض البيانات المتاحة محلياً فقط.</div>` : ''}
        <ul class="nav nav-pills ud-tabs mb-3 flex-wrap gap-1">${tabs.map(([k, label], i) =>
            `<li class="nav-item"><button type="button" class="nav-link ${i ? '' : 'active'}" data-bs-toggle="pill" data-bs-target="#ud-${k}">${label}</button></li>`).join('')}</ul>
        <div class="tab-content">${tabs.map(([k, , content], i) =>
            `<div class="tab-pane fade ${i ? '' : 'show active'}" id="ud-${k}">${content}</div>`).join('')}</div>`;

    const footer = [{ html: '<i class="bi bi-pencil"></i> تعديل البيانات', cls: 'btn-outline-secondary', fn: () => editUser(id) }];
    openView({ title: `ملف المستخدم: ${u.full_name}`, body, actions: footer });
}

/* ---------- تعديل وحذف ---------- */
const ROLE_OPTIONS = [['consumer', 'مستهلك'], ['restaurant', 'مطعم'], ['charity', 'جمعية خيرية'], ['admin', 'مدير']];

async function editUser(id) {
    const u = { ...(state.users.find(x => String(x.user_id) === String(id)) || {}), ...(state.pending.find(x => String(x.user_id) === String(id)) || {}) };
    if (!u.user_id) return;
    const extra = u.role === 'restaurant'
        ? [{ key: 'business_name', label: 'اسم المطعم' }, { key: 'address', label: 'العنوان' }]
        : u.role === 'charity'
        ? [{ key: 'charity_name', label: 'اسم الجمعية' }, { key: 'license_number', label: 'رقم الترخيص' }]
        : [];
    const fields = [
        { key: 'full_name', label: 'الاسم الكامل', required: true },
        { key: 'email', label: 'البريد الإلكتروني', type: 'email', required: true },
        { key: 'phone', label: 'الهاتف' },
        { key: 'role', label: 'الدور', type: 'select', options: ROLE_OPTIONS },
        ...extra,
        { key: 'compliance_points', label: 'نقاط الالتزام (0 - 100)', type: 'number' },
        { key: 'is_verified', label: 'حساب موثق', type: 'checkbox' }
    ];
    const data = await editDialog({ title: `تعديل: ${u.full_name}`, fields, values: { ...u, is_verified: !!u.is_verified } });
    if (!data) return;
    // يتطلب مسار PUT /admin/users/:id في الخادم
    const d = await apiRequest(`/admin/users/${id}`, 'PUT', data);
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`تعديل المستخدم: ${u.full_name}`, id);
    showAlert(d.message || 'تم حفظ التعديلات.', 'success');
    loadAll();
}

async function deleteUser(id, name) {
    if (!await confirmDialog({ title: 'حذف المستخدم', body: `سيتم حذف حساب «${name}» وكل بياناته نهائياً ولا يمكن التراجع.`, okText: 'حذف نهائي', okClass: 'btn-danger' })) return;
    // يتطلب مسار DELETE /admin/users/:id في الخادم
    const d = await apiRequest(`/admin/users/${id}`, 'DELETE');
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`حذف المستخدم: ${name}`, id);
    showAlert(d.message || 'تم حذف المستخدم.', 'warning');
    loadAll();
}

async function editReport(id) {
    const r = state.reports.find(x => String(x.review_id) === String(id));
    if (!r) return;
    const fields = [
        { key: 'comment', label: 'تفاصيل البلاغ', type: 'textarea', required: true },
        { key: 'report_status', label: 'الحالة', type: 'select', options: [['pending', 'قيد المراجعة'], ['resolved', 'تمت المعالجة']] }
    ];
    const data = await editDialog({ title: `تعديل بلاغ ضد: ${r.business_name}`, fields, values: { ...r, report_status: r.report_status === 'pending' ? 'pending' : 'resolved' } });
    if (!data) return;
    // يتطلب مسار PUT /reviews/reports/:id في الخادم
    const d = await apiRequest(`/reviews/reports/${id}`, 'PUT', data);
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`تعديل بلاغ ضد ${r.business_name}`);
    showAlert(d.message || 'تم حفظ التعديلات.', 'success');
    loadReports();
}

async function deleteReport(id, name) {
    if (!await confirmDialog({ title: 'حذف البلاغ', body: `سيتم حذف البلاغ ضد «${name}» نهائياً.`, okText: 'حذف', okClass: 'btn-danger' })) return;
    // يتطلب مسار DELETE /reviews/reports/:id في الخادم
    const d = await apiRequest(`/reviews/reports/${id}`, 'DELETE');
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`حذف بلاغ ضد ${name}`);
    showAlert(d.message || 'تم حذف البلاغ.', 'warning');
    loadReports();
}

/* ---------- التحميل والأحداث ---------- */
async function loadAll() {
    await Promise.all([loadStats(), loadPendingAccounts(), loadReports(), loadUsers(), loadMeals(), loadMealReports(), loadOrders()]);
    $('lastUpdate').textContent = `آخر تحديث: ${new Date().toLocaleTimeString('ar-JO')}`;
}

document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('verify-btn')) verifyAccount(b.dataset.id, b.dataset.name);
    else if (b.classList.contains('reject-btn')) rejectAccount(b.dataset.id, b.dataset.name);
    else if (b.classList.contains('resolve-btn')) resolveReport(b.dataset.id, Number(b.dataset.deduct), b.dataset.name);
    else if (b.classList.contains('status-btn')) toggleUser(b.dataset.id, Number(b.dataset.suspend), b.dataset.name);
    else if (b.classList.contains('edit-user-btn')) editUser(b.dataset.id);
    else if (b.classList.contains('del-user-btn')) deleteUser(b.dataset.id, b.dataset.name);
    else if (b.classList.contains('edit-report-btn')) editReport(b.dataset.id);
    else if (b.classList.contains('del-report-btn')) deleteReport(b.dataset.id, b.dataset.name);
    else if (b.classList.contains('copy-btn')) navigator.clipboard.writeText(b.dataset.copy).then(() => showAlert('تم نسخ البريد.', 'info'));
    else if (b.classList.contains('user-link')) openUserDetails(b.dataset.id);
    else if (b.classList.contains('meal-review-btn')) reviewMeal(b.dataset.id);
    else if (b.classList.contains('meal-suspend-btn')) toggleMeal(b.dataset.id, Number(b.dataset.suspend), b.dataset.name);
    else if (b.classList.contains('meal-del-btn')) deleteMeal(b.dataset.id, b.dataset.name);
    else if (b.classList.contains('close-mreport-btn')) closeMealReport(b.dataset.id, b.dataset.meal);
    else if (b.classList.contains('order-view-btn')) openOrderDetails(b.dataset.id);
    else if (b.classList.contains('pipe-chip')) {
        const sel = $('orderStatus');
        sel.value = sel.value === b.dataset.status ? '' : b.dataset.status;
        renderOrders();
    }
});

// صور الوجبات المعطوبة: نستبدلها بأيقونة بدل الصورة المكسورة
document.addEventListener('error', e => {
    const t = e.target;
    if (t.classList && t.classList.contains('meal-thumb')) {
        const span = document.createElement('span');
        span.className = 'meal-thumb meal-thumb-empty';
        span.innerHTML = '<i class="bi bi-image"></i>';
        t.replaceWith(span);
    }
}, true);

document.addEventListener('change', e => {
    if (e.target.classList.contains('row-check')) {
        e.target.checked ? state.selected.add(e.target.dataset.id) : state.selected.delete(e.target.dataset.id);
        updateBulk();
    }
});
$('checkAll').addEventListener('change', e => {
    document.querySelectorAll('.row-check').forEach(c => {
        c.checked = e.target.checked;
        e.target.checked ? state.selected.add(c.dataset.id) : state.selected.delete(c.dataset.id);
    });
    updateBulk();
});
$('bulkVerify').addEventListener('click', bulkVerify);
$('bulkClear').addEventListener('click', () => { state.selected.clear(); $('checkAll').checked = false; renderPending(); });

['pendingSearch', 'pendingRole'].forEach(id => $(id).addEventListener('input', renderPending));
['reportSearch', 'reportStatus'].forEach(id => $(id).addEventListener('input', renderReports));
['userSearch', 'userRole', 'userState'].forEach(id => $(id).addEventListener('input', renderUsers));
['mealSearch', 'mealStatus', 'mealReported'].forEach(id => $(id).addEventListener('input', renderMeals));
['orderSearch', 'orderStatus'].forEach(id => $(id).addEventListener('input', renderOrders));

$('exportPending').addEventListener('click', () => exportCSV('pending',
    ['النوع', 'الجهة', 'المسؤول', 'البريد', 'الهاتف', 'رقم الترخيص'],
    state.pending.map(a => [a.role, a.business_name || a.charity_name, a.full_name, a.email, a.phone, a.license_number])));
$('exportReports').addEventListener('click', () => exportCSV('reports',
    ['المطعم', 'المُبلِّغ', 'الهاتف', 'البلاغ', 'النقاط', 'الحالة'],
    state.reports.map(r => [r.business_name, r.reporter_name, r.reporter_phone, r.comment, r.compliance_points, r.report_status])));
$('exportUsers').addEventListener('click', () => exportCSV('users',
    ['#', 'الاسم', 'البريد', 'الدور', 'موثق', 'النقاط'],
    state.users.map(u => [u.user_id, u.full_name, u.email, u.role, u.is_verified ? 'نعم' : 'لا', u.compliance_points])));
$('exportMeals').addEventListener('click', () => exportCSV('meals',
    ['#', 'الوجبة', 'المطعم', 'السعر الأصلي', 'السعر بعد التخفيض', 'الكمية', 'ينتهي العرض', 'الحالة', 'بلاغات مفتوحة'],
    state.meals.map(m => [m.meal_id, m.meal_name, m.business_name, m.original_price, m.discounted_price, m.quantity, m.expires_at, (MEAL_STATUS[mealState(m)] || [mealState(m)])[0], openMealReports(m)])));
$('exportOrders').addEventListener('click', () => exportCSV('orders',
    ['رقم الطلب', 'الوجبة', 'المطعم', 'العميل', 'المبلغ', 'المرحلة', 'التاريخ'],
    state.orders.map(o => [orderNo(o), o.meal_name, o.restaurant_name, o.customer_name, o.total_price, (ORDER_BADGE[orderStatus(o)] || [orderStatus(o)])[0], o.created_at])));

$('pendingCard').addEventListener('click', () => bootstrap.Tab.getOrCreateInstance($('tabPendingBtn')).show());
$('refreshBtn').addEventListener('click', () => { loadAll(); showAlert('تم تحديث البيانات.', 'info'); });
$('printBtn').addEventListener('click', () => window.print());
$('clearLog').addEventListener('click', async () => {
    if (await confirmDialog({ title: 'مسح السجل', body: 'سيتم حذف سجل النشاط من هذا المتصفح.', okText: 'مسح', okClass: 'btn-danger' })) {
        localStorage.removeItem('adminLog'); renderLog();
    }
});

let autoTimer;
$('autoRefresh').addEventListener('change', e => {
    clearInterval(autoTimer);
    if (e.target.checked) autoTimer = setInterval(loadAll, 60000);
});

$('logoutBtn').addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'تسجيل الخروج', body: 'هل تريد الخروج من لوحة الإدارة؟', okText: 'خروج', okClass: 'btn-warning' })) return;
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = 'login.html';
});


/* يُضاف في admin.html بعد admin.js */

// 1) أي خطأ من الخادم يظهر برسالة واضحة بدل أن يبدو الزر معطلاً، مع منع تكرار الطلب
const inFlight = new Set();
const rawApi = apiRequest;
apiRequest = async function (url, method = 'GET', body) {
    const write = method !== 'GET';
    const key = `${method} ${url}`;
    if (write && inFlight.has(key)) return { error: 'الطلب قيد التنفيذ، انتظر لحظة.' };
    if (write) { inFlight.add(key); document.body.style.cursor = 'progress'; }
    try {
        const d = await rawApi(url, method, body);
        if (d && d.success === false && !d.error) d.error = d.message;
        if (write && d && !d.error) scheduleRefresh();
        return d ?? { error: `لا يوجد رد من الخادم (${key})` };
    } catch (e) {
        console.error(key, e);
        return { error: `فشل الطلب ${key}. تأكد أن المسار موجود في الخادم وأن الخادم يعمل.` };
    } finally {
        if (write) { inFlight.delete(key); document.body.style.cursor = ''; }
    }
};

// 2) رسائل الخطأ تبقى ظاهرة مدة أطول
showAlert = function (message, type = 'success') {
    const box = $('alertBox');
    box.className = `alert alert-${type}`;
    box.textContent = message;
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => box.classList.add('d-none'), type === 'danger' ? 9000 : 4000);
};

// 3) تذكّر آخر تبويب 
const store = {
    get: k => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} }
};
document.addEventListener('shown.bs.tab', e => {
    const t = e.target.dataset.bsTarget;
    if (e.target.closest('.admin-tabs')) store.set('adminTab', t);
});
const savedTab = document.querySelector(`.admin-tabs [data-bs-target="${store.get('adminTab')}"]`);
if (savedTab) bootstrap.Tab.getOrCreateInstance(savedTab).show();

// 4) اختصارات: "/" للبحث، وEnter على بطاقة "بانتظار التوثيق"
document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.target.matches('input, textarea, select') || document.querySelector('.modal.show')) return;
    const search = document.querySelector('.tab-pane.active .search');
    if (search) { e.preventDefault(); search.focus(); }
});
$('pendingCard').addEventListener('keydown', e => { if (e.key === 'Enter') $('pendingCard').click(); });

// 5) تحديث تلقائي بعد كل إجراء وعند تغيير التبويب (بدل مفتاح "تحديث تلقائي")
let refreshTimer;
function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => loadAll(), 400);
}
$('autoRefresh').closest('.form-switch').classList.add('d-none');
document.addEventListener('shown.bs.tab', e => { if (e.target.closest('.admin-tabs')) scheduleRefresh(); });

// 6) إذا فشل تحميل المستخدمين يظهر السبب بدل جدول فارغ
loadUsers = async function () {
    const rows = await apiRequest('/admin/users');
    if (!Array.isArray(rows)) {
        $('cntUsers').textContent = '!';
        $('usersTable').innerHTML = emptyRow(7, 'bi-exclamation-triangle', `تعذر تحميل المستخدمين: ${esc(rows?.error || rows?.message || 'خطأ غير معروف')}`);
        return;
    }
    state.users = rows;
    $('cntUsers').textContent = rows.length;
    renderUsers();
};
scheduleRefresh();

renderLog();
loadAll();