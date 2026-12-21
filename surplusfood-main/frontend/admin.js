(() => {
    'use strict';

    /* ---------- حماية الصفحة ---------- */
    let currentUser = null;
    try { currentUser = JSON.parse(localStorage.getItem('user') || 'null'); } catch (_) {}
    const token = localStorage.getItem('token');

    if (!token || !currentUser || currentUser.role !== 'admin') {
        window.location.replace('login.html');
        return; // إيقاف التنفيذ حتى لا تظهر أخطاء بعد إعادة التوجيه
    }

    /* ---------- أدوات مساعدة ---------- */
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? '').replace(/[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = n => Number(n || 0).toLocaleString('en-US');
    const safeUrl = u => (/^https?:\/\//i.test(u || '') ? esc(u) : '');

    $('adminWelcome').textContent = `مرحباً، ${currentUser.full_name || ''}`;

    const ROLES = {
        admin:      { text: 'مدير',         cls: 'bg-dark',            color: '#0f2e2a' },
        restaurant: { text: 'مطعم',         cls: 'bg-primary',         color: '#2f6db5' },
        charity:    { text: 'جمعية خيرية',  cls: 'bg-info text-dark',  color: '#c4412f' },
        consumer:   { text: 'مستهلك',       cls: 'bg-secondary',       color: '#8a9690' }
    };
    const roleBadge = role => {
        const r = ROLES[role] || { text: role, cls: 'bg-secondary' };
        return `<span class="badge ${r.cls}">${esc(r.text)}</span>`;
    };
    const emptyRow = (icon, text) =>
        `<tr><td colspan="6" class="empty-state"><i class="bi ${icon}"></i>${text}</td></tr>`;

    async function api(path, method = 'GET', body) {
        try {
            return (await apiRequest(path, method, body)) || {};
        } catch (_) {
            return { error: 'تعذّر الاتصال بالخادم. تحقق من الاتصال وحاول مرة أخرى.' };
        }
    }

    function toast(message, type = 'success') {
        const el = document.createElement('div');
        el.className = `toast-lite ${type}`;
        el.textContent = message;
        $('toastStack').appendChild(el);
        setTimeout(() => el.remove(), 4000);
    }

    /* ---------- نافذة التأكيد ---------- */
    const modalEl = $('confirmModal');
    const modal = new bootstrap.Modal(modalEl);
    function confirmDialog({ title, body, okText = 'تأكيد', okClass = 'btn-success' }) {
        return new Promise(resolve => {
            $('confirmTitle').textContent = title;
            $('confirmBody').textContent = body;
            const ok = $('confirmOk');
            ok.textContent = okText;
            ok.className = `btn ${okClass}`;
            let result = false;
            ok.onclick = () => { result = true; modal.hide(); };
            modalEl.addEventListener('hidden.bs.modal', () => resolve(result), { once: true });
            modal.show();
        });
    }

    /* ---------- الحالة ---------- */
    let users = [];
    let reports = [];
    const PAGE = 15;
    let shown = PAGE;

    /* ---------- الإحصاءات ---------- */
    async function loadStats() {
        const d = await api('/admin/stats');
        if (d.error) return toast(d.error, 'danger');
        $('statRescued').textContent = num(d.total_rescued_meals);
        $('statCo2').textContent = num(d.co2_avoided_kg);
        $('statRestaurants').textContent = num(d.verified_restaurants);
        $('statCharities').textContent = num(d.verified_charities);
        $('statConsumers').textContent = num(d.total_consumers);
        $('statPending').textContent = num(d.pending_verifications);
    }

    /* ---------- طلبات التوثيق ---------- */
    async function loadPending() {
        const rows = await api('/admin/pending-accounts');
        const tbody = $('pendingTable');
        if (rows.error) { tbody.innerHTML = emptyRow('bi-wifi-off', esc(rows.error)); return; }
        const list = Array.isArray(rows) ? rows : [];
        $('pendingCount').textContent = list.length;

        if (!list.length) {
            tbody.innerHTML = emptyRow('bi-check2-circle', 'لا توجد طلبات توثيق معلقة. كل شيء محدّث.');
            return;
        }
        tbody.innerHTML = list.map(a => {
            const isRest = a.role === 'restaurant';
            const doc = safeUrl(a.license_doc_url);
            const docLink = doc
                ? `<div class="mt-1"><a href="${doc}" target="_blank" rel="noopener noreferrer" class="small">عرض وثيقة الترخيص</a></div>` : '';
            const details = isRest
                ? `<small>العنوان: ${esc(a.address) || '-'}</small>${docLink}`
                : `<small>رقم الترخيص: ${esc(a.license_number) || '-'}</small>${docLink}`;
            return `
            <tr>
                <td>${roleBadge(a.role)}</td>
                <td class="fw-bold">${esc(isRest ? a.business_name : a.charity_name) || '-'}</td>
                <td>${esc(a.full_name)}</td>
                <td><div>${esc(a.email)}</div><small class="text-muted">${esc(a.phone)}</small></td>
                <td class="cell-note">${details}</td>
                <td><div class="d-flex gap-1">
                    <button class="btn btn-success btn-sm" data-action="verify" data-id="${esc(a.user_id)}" data-role="${esc(a.role)}" data-name="${esc((isRest ? a.business_name : a.charity_name) || a.full_name)}"><i class="bi bi-check-lg"></i> توثيق</button>
                    <button class="btn btn-outline-danger btn-sm" data-action="reject" data-id="${esc(a.user_id)}" data-name="${esc((isRest ? a.business_name : a.charity_name) || a.full_name)}"><i class="bi bi-x-lg"></i> رفض</button>
                </div></td>
            </tr>`;
        }).join('');
    }

    async function verifyAccount(id, name, btn) {
        const ok = await confirmDialog({
            title: 'توثيق الحساب',
            body: `سيتم توثيق وتفعيل حساب «${name}». هل تريد المتابعة؟`,
            okText: 'توثيق الحساب'
        });
        if (!ok) return;
        await runAction(btn, () => api(`/admin/verify/${id}`, 'PUT'), 'success');
    }

    async function rejectAccount(id, name, btn) {
        const ok = await confirmDialog({
            title: 'رفض الحساب',
            body: `سيتم رفض وحذف حساب «${name}» نهائياً، ولا يمكن التراجع عن ذلك.`,
            okText: 'رفض وحذف',
            okClass: 'btn-danger'
        });
        if (!ok) return;
        await runAction(btn, () => api(`/admin/reject/${id}`, 'DELETE'), 'warning');
    }

    async function runAction(btn, fn, okType) {
        if (btn) btn.disabled = true;
        const d = await fn();
        if (d.error) { toast(d.error, 'danger'); if (btn) btn.disabled = false; return; }
        toast(d.message || 'تم تنفيذ العملية', okType);
        loadAll();
    }

    /* ---------- البلاغات ---------- */
    async function loadReports() {
        const rows = await api('/reviews/reports');
        if (rows.error) { $('reportsTable').innerHTML = emptyRow('bi-wifi-off', esc(rows.error)); return; }
        reports = Array.isArray(rows) ? rows : [];
        $('reportsCount').textContent = reports.filter(r => r.report_status === 'pending').length;
        renderReports();
    }

    function pointsClass(p) {
        p = Number(p);
        return p >= 80 ? 'ok' : p >= 50 ? 'mid' : 'low';
    }

    function renderReports() {
        const f = $('reportFilter').value;
        const list = reports.filter(r => f === 'all' || (f === 'pending') === (r.report_status === 'pending'));
        if (!list.length) {
            $('reportsTable').innerHTML = emptyRow('bi-shield-check', f === 'pending' ? 'لا توجد بلاغات قيد المراجعة.' : 'لا توجد بلاغات.');
            return;
        }
        $('reportsTable').innerHTML = list.map(r => {
            const pending = r.report_status === 'pending';
            return `
            <tr>
                <td class="fw-bold">${esc(r.business_name)}</td>
                <td><div>${esc(r.reporter_name)}</div><small class="text-muted">${esc(r.reporter_phone)}</small></td>
                <td class="cell-note">${esc(r.comment)}</td>
                <td><span class="points ${pointsClass(r.compliance_points)}">${esc(r.compliance_points)}</span></td>
                <td>${pending ? '<span class="badge bg-danger">قيد المراجعة</span>' : '<span class="badge bg-success">تمت المعالجة</span>'}</td>
                <td>${pending ? `<div class="d-flex flex-wrap gap-1">
                    <button class="btn btn-outline-danger btn-sm" data-action="resolve" data-id="${esc(r.review_id)}" data-deduct="10" data-name="${esc(r.business_name)}">خصم 10 نقاط وإغلاق</button>
                    <button class="btn btn-outline-secondary btn-sm" data-action="resolve" data-id="${esc(r.review_id)}" data-deduct="0" data-name="${esc(r.business_name)}">إغلاق بدون خصم</button>
                </div>` : '<small class="text-muted">مغلق</small>'}</td>
            </tr>`;
        }).join('');
    }

    async function resolveReport(id, deduct, name, btn) {
        const ok = await confirmDialog({
            title: 'إغلاق البلاغ',
            body: deduct > 0
                ? `سيتم خصم ${deduct} نقاط من «${name}» وإغلاق البلاغ.`
                : `سيتم إغلاق البلاغ على «${name}» دون خصم نقاط.`,
            okText: 'إغلاق البلاغ',
            okClass: deduct > 0 ? 'btn-danger' : 'btn-secondary'
        });
        if (!ok) return;
        await runAction(btn, () => api(`/reviews/reports/${id}/resolve`, 'PUT', { deduct_points: deduct }), 'success');
    }

    /* ---------- المستخدمون ---------- */
    async function loadUsers() {
        const rows = await api('/admin/users');
        if (rows.error) { $('usersTable').innerHTML = emptyRow('bi-wifi-off', esc(rows.error)); return; }
        users = Array.isArray(rows) ? rows : [];
        $('usersCount').textContent = users.length;
        renderDistribution();
        renderUsers();
    }

    function renderDistribution() {
        const counts = {};
        users.forEach(u => counts[u.role] = (counts[u.role] || 0) + 1);
        const total = users.length || 1;
        $('distTotal').textContent = `${num(users.length)} مستخدم`;
        $('distBar').innerHTML = Object.keys(ROLES).map(k =>
            `<span style="width:${(counts[k] || 0) / total * 100}%;background:${ROLES[k].color}" title="${ROLES[k].text}"></span>`).join('');
        $('distLegend').innerHTML = Object.keys(ROLES).map(k =>
            `<span><i class="dot" style="background:${ROLES[k].color}"></i>${ROLES[k].text}: ${num(counts[k] || 0)}</span>`).join('');
    }

    function filteredUsers() {
        const q = $('userSearch').value.trim().toLowerCase();
        const role = $('roleFilter').value;
        const st = $('statusFilter').value;
        return users.filter(u =>
            (!role || u.role === role) &&
            (st === '' || String(u.is_verified ? 1 : 0) === st) &&
            (!q || `${u.full_name} ${u.email}`.toLowerCase().includes(q)));
    }

    function renderUsers() {
        const list = filteredUsers();
        if (!list.length) {
            $('usersTable').innerHTML = emptyRow('bi-search', 'لا توجد نتائج مطابقة.');
            $('moreWrap').classList.add('d-none');
            return;
        }
        $('usersTable').innerHTML = list.slice(0, shown).map(u => `
            <tr>
                <td class="text-muted">#${esc(u.user_id)}</td>
                <td class="fw-bold">${esc(u.full_name)}</td>
                <td>${esc(u.email)}</td>
                <td>${roleBadge(u.role)}</td>
                <td>${u.is_verified ? '<span class="badge bg-success">موثق</span>' : '<span class="badge bg-warning text-dark">بانتظار التوثيق</span>'}</td>
                <td><span class="points ${u.role === 'restaurant' ? pointsClass(u.compliance_points) : ''}">${esc(u.compliance_points)}</span></td>
            </tr>`).join('');
        const more = list.length > shown;
        $('moreWrap').classList.toggle('d-none', !more);
        $('moreBtn').textContent = `عرض المزيد (${list.length - shown})`;
    }

    function exportCsv() {
        const list = filteredUsers();
        if (!list.length) return toast('لا توجد بيانات للتصدير.', 'warning');
        // منع حقن الصيغ في Excel (=, +, -, @)
        const cell = v => {
            let s = String(v ?? '');
            if (/^[=+\-@]/.test(s)) s = "'" + s;
            return `"${s.replace(/"/g, '""')}"`;
        };
        const head = ['الرقم', 'الاسم', 'البريد الإلكتروني', 'الدور', 'الحالة', 'نقاط الالتزام'];
        const lines = list.map(u => [u.user_id, u.full_name, u.email,
            (ROLES[u.role] || {}).text || u.role, u.is_verified ? 'موثق' : 'بانتظار التوثيق', u.compliance_points].map(cell).join(','));
        const blob = new Blob(['\ufeff' + [head.map(cell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `users-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(a.href);
    }

    /* ---------- تحميل الكل ---------- */
    let loading = false;
    async function loadAll() {
        if (loading) return;
        loading = true;
        const icon = $('refreshBtn').querySelector('i');
        icon.classList.add('spin');
        $('refreshBtn').disabled = true;
        await Promise.all([loadStats(), loadPending(), loadReports(), loadUsers()]);
        $('lastUpdated').textContent = 'آخر تحديث: ' + new Date().toLocaleTimeString('ar-JO', { hour: '2-digit', minute: '2-digit' });
        $('refreshBtn').disabled = false;
        icon.classList.remove('spin');
        loading = false;
    }

    /* ---------- الأحداث ---------- */
    document.addEventListener('click', e => {
        const b = e.target.closest('[data-action]');
        if (!b) return;
        const { action, id, name } = b.dataset;
        if (action === 'verify') verifyAccount(id, name, b);
        if (action === 'reject') rejectAccount(id, name, b);
        if (action === 'resolve') resolveReport(id, Number(b.dataset.deduct), name, b);
    });

    $('refreshBtn').addEventListener('click', loadAll);
    $('reportFilter').addEventListener('change', renderReports);
    ['userSearch', 'roleFilter', 'statusFilter'].forEach(id =>
        $(id).addEventListener(id === 'userSearch' ? 'input' : 'change', () => { shown = PAGE; renderUsers(); }));
    $('moreBtn').addEventListener('click', () => { shown += PAGE; renderUsers(); });
    $('exportBtn').addEventListener('click', exportCsv);
    $('logoutBtn').addEventListener('click', () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.replace('login.html');
    });

    // تحديث تلقائي كل دقيقة عندما تكون الصفحة ظاهرة
    setInterval(() => { if (!document.hidden && !modalEl.classList.contains('show')) loadAll(); }, 60000);

    loadAll();
})();