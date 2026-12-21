const currentUser = JSON.parse(localStorage.getItem('user') || 'null');
const token = localStorage.getItem('token');

if (!token || !currentUser || currentUser.role !== 'admin') {
    alert('هذه الصفحة مخصصة لمدير المنصة فقط.');
    window.location.href = 'login.html';
}

const $ = id => document.getElementById(id);
$('adminWelcome').textContent = `مرحباً، ${currentUser.full_name}`;

const state = { pending: [], reports: [], users: [], selected: new Set() };

/* ---------- أدوات مساعدة ---------- */
// حماية من حقن HTML: كل نص قادم من المستخدمين يمر من هنا
function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// السماح فقط بروابط http/https لوثائق الترخيص
function safeUrl(u) {
    try { const p = new URL(u, location.href); return ['http:', 'https:'].includes(p.protocol) ? p.href : ''; } catch { return ''; }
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
function logAction(text) {
    const log = JSON.parse(localStorage.getItem('adminLog') || '[]');
    log.unshift({ text, at: new Date().toISOString() });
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
            <td class="fw-bold">${esc(name || '-')}</td>
            <td>${esc(a.full_name)}</td>
            <td><div>${esc(a.email)}</div><small class="text-muted">${esc(a.phone)}</small>
                <button class="btn btn-link btn-sm p-0 ms-1 copy-btn" data-copy="${esc(a.email)}" title="نسخ البريد"><i class="bi bi-clipboard"></i></button></td>
            <td>${details}</td>
            <td><div class="d-flex gap-1">
                <button class="btn btn-success btn-sm verify-btn" data-id="${esc(a.user_id)}" data-role="${esc(a.role)}" data-name="${esc(name || a.full_name)}"><i class="bi bi-check-lg"></i> توثيق</button>
                <button class="btn btn-outline-danger btn-sm reject-btn" data-id="${esc(a.user_id)}" data-name="${esc(name || a.full_name)}"><i class="bi bi-x-lg"></i> رفض</button>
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
    logAction(`توثيق: ${name}`);
    showAlert(d.message, 'success');
    loadAll();
}

async function rejectAccount(id, name) {
    if (!await confirmDialog({ title: 'رفض الحساب', body: `سيتم رفض وحذف حساب «${name}» نهائياً.`, okText: 'رفض وحذف', okClass: 'btn-danger' })) return;
    const d = await apiRequest(`/admin/reject/${id}`, 'DELETE');
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`رفض وحذف: ${name}`);
    showAlert(d.message, 'warning');
    loadAll();
}

async function bulkVerify() {
    const ids = [...state.selected];
    if (!await confirmDialog({ title: 'توثيق جماعي', body: `سيتم توثيق ${ids.length} حساب. هل تريد المتابعة؟` })) return;
    let ok = 0;
    for (const id of ids) {
        const d = await apiRequest(`/admin/verify/${id}`, 'PUT');
        if (!d.error) ok++;
    }
    logAction(`توثيق جماعي: ${ok} من ${ids.length}`);
    showAlert(`تم توثيق ${ok} من ${ids.length} حساب.`, ok === ids.length ? 'success' : 'warning');
    loadAll();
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
            <td>${isOpen ? `<div class="d-flex gap-1 flex-wrap">
                <button class="btn btn-outline-danger btn-sm resolve-btn" data-id="${esc(r.review_id)}" data-deduct="10" data-name="${esc(r.business_name)}">خصم 10 نقاط وإغلاق</button>
                <button class="btn btn-outline-secondary btn-sm resolve-btn" data-id="${esc(r.review_id)}" data-deduct="0" data-name="${esc(r.business_name)}">إغلاق بدون خصم</button>
            </div>` : '<small class="text-muted">مغلق</small>'}</td>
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
        const status = sus ? '<span class="badge bg-danger">موقوف</span>'
            : u.is_verified ? '<span class="badge bg-success">موثق</span>'
            : '<span class="badge bg-warning text-dark">بانتظار التوثيق</span>';
        const action = u.role === 'admin' ? '<small class="text-muted">—</small>'
            : `<button class="btn btn-sm ${sus ? 'btn-outline-success' : 'btn-outline-danger'} status-btn" data-id="${esc(u.user_id)}" data-suspend="${sus ? 0 : 1}" data-name="${esc(u.full_name)}">
                <i class="bi ${sus ? 'bi-play-circle' : 'bi-slash-circle'}"></i> ${sus ? 'تفعيل' : 'إيقاف'}</button>`;
        return `<tr>
            <td>#${esc(u.user_id)}</td><td class="fw-bold">${esc(u.full_name)}</td><td>${esc(u.email)}</td>
            <td>${formatRole(u.role)}</td><td>${status}</td><td>${pointsPill(u.compliance_points)}</td><td>${action}</td></tr>`;
    }).join('');
}

async function toggleUser(id, suspend, name) {
    const verb = suspend ? 'إيقاف' : 'تفعيل';
    if (!await confirmDialog({ title: `${verb} الحساب`, body: `هل تريد ${verb} حساب «${name}»؟`, okText: verb, okClass: suspend ? 'btn-danger' : 'btn-success' })) return;
    // يتطلب مسار PUT /admin/users/:id/status في الخادم (يستقبل { suspended: true|false })
    const d = await apiRequest(`/admin/users/${id}/status`, 'PUT', { suspended: !!suspend });
    if (d.error) return showAlert(d.error, 'danger');
    logAction(`${verb} الحساب: ${name}`);
    showAlert(d.message || `تم ${verb} الحساب.`, 'success');
    loadUsers();
}

/* ---------- التحميل والأحداث ---------- */
async function loadAll() {
    await Promise.all([loadStats(), loadPendingAccounts(), loadReports(), loadUsers()]);
    $('lastUpdate').textContent = `آخر تحديث: ${new Date().toLocaleTimeString('ar-JO')}`;
}

document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('verify-btn')) verifyAccount(b.dataset.id, b.dataset.name);
    else if (b.classList.contains('reject-btn')) rejectAccount(b.dataset.id, b.dataset.name);
    else if (b.classList.contains('resolve-btn')) resolveReport(b.dataset.id, Number(b.dataset.deduct), b.dataset.name);
    else if (b.classList.contains('status-btn')) toggleUser(b.dataset.id, Number(b.dataset.suspend), b.dataset.name);
    else if (b.classList.contains('copy-btn')) navigator.clipboard.writeText(b.dataset.copy).then(() => showAlert('تم نسخ البريد.', 'info'));
});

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

$('exportPending').addEventListener('click', () => exportCSV('pending',
    ['النوع', 'الجهة', 'المسؤول', 'البريد', 'الهاتف', 'رقم الترخيص'],
    state.pending.map(a => [a.role, a.business_name || a.charity_name, a.full_name, a.email, a.phone, a.license_number])));
$('exportReports').addEventListener('click', () => exportCSV('reports',
    ['المطعم', 'المُبلِّغ', 'الهاتف', 'البلاغ', 'النقاط', 'الحالة'],
    state.reports.map(r => [r.business_name, r.reporter_name, r.reporter_phone, r.comment, r.compliance_points, r.report_status])));
$('exportUsers').addEventListener('click', () => exportCSV('users',
    ['#', 'الاسم', 'البريد', 'الدور', 'موثق', 'النقاط'],
    state.users.map(u => [u.user_id, u.full_name, u.email, u.role, u.is_verified ? 'نعم' : 'لا', u.compliance_points])));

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

renderLog();
loadAll();