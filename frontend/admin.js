const currentUser = JSON.parse(localStorage.getItem('user') || 'null');
const token = localStorage.getItem('token');

if (!token || !currentUser || currentUser.role !== 'admin') {
    alert('هذه الصفحة مخصصة لمدير المنصة فقط.');
    window.location.href = 'login.html';
}

document.getElementById('adminWelcome').textContent = `مرحباً، ${currentUser.full_name}`;

const pendingTable = document.getElementById('pendingTable');
const reportsTable = document.getElementById('reportsTable');
const usersTable = document.getElementById('usersTable');
const alertBox = document.getElementById('alertBox');

function showAlert(message, type = 'success') {
    alertBox.className = `alert alert-${type}`;
    alertBox.classList.remove('d-none');
    alertBox.textContent = message;
    setTimeout(() => alertBox.classList.add('d-none'), 4000);
}

function formatRole(role) {
    const map = {
        admin: { text: 'مدير', cls: 'bg-dark' },
        restaurant: { text: 'مطعم', cls: 'bg-primary' },
        charity: { text: 'جمعية خيرية', cls: 'bg-info text-dark' },
        consumer: { text: 'مستهلك', cls: 'bg-secondary' }
    };
    const item = map[role] || { text: role, cls: 'bg-secondary' };
    return `<span class="badge ${item.cls}">${item.text}</span>`;
}

async function loadStats() {
    const data = await apiRequest('/admin/stats');
    if (data.error) return;

    document.getElementById('statRescued').textContent = data.total_rescued_meals;
    document.getElementById('statCo2').textContent = data.co2_avoided_kg;
    document.getElementById('statRestaurants').textContent = data.verified_restaurants;
    document.getElementById('statCharities').textContent = data.verified_charities;
    document.getElementById('statConsumers').textContent = data.total_consumers;
    document.getElementById('statPending').textContent = data.pending_verifications;
}

async function loadPendingAccounts() {
    const rows = await apiRequest('/admin/pending-accounts');

    if (!Array.isArray(rows) || rows.length === 0) {
        pendingTable.innerHTML = `
            <tr><td colspan="6" class="text-center text-muted py-4">لا توجد طلبات توثيق معلقة حالياً.</td></tr>
        `;
        return;
    }

    pendingTable.innerHTML = rows.map(acc => {
        const docLink = acc.license_doc_url
            ? `<div class="mt-1"><a href="${acc.license_doc_url}" target="_blank" rel="noopener noreferrer" class="small text-decoration-underline">عرض وثيقة الترخيص</a></div>`
            : '';

        const detailsHtml = acc.role === 'restaurant'
            ? `<small>العنوان: ${acc.address || '-'}</small>`
            : `<small>رقم الترخيص: ${acc.license_number || '-'}</small>${docLink}`;

        return `
            <tr>
                <td>${formatRole(acc.role)}</td>
                <td class="fw-bold">${acc.role === 'restaurant' ? (acc.business_name || '-') : (acc.charity_name || '-')}</td>
                <td>${acc.full_name}</td>
                <td>
                    <div>${acc.email}</div>
                    <small class="text-muted">${acc.phone}</small>
                </td>
                <td>${detailsHtml}</td>
                <td>
                    <div class="d-flex gap-1">
                        <button class="btn btn-success btn-sm verify-btn" data-id="${acc.user_id}" data-role="${acc.role}">
                            <i class="bi bi-check-lg"></i> توثيق
                        </button>
                        <button class="btn btn-outline-danger btn-sm reject-btn" data-id="${acc.user_id}">
                            <i class="bi bi-x-lg"></i> رفض
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    document.querySelectorAll('.verify-btn').forEach(btn => {
        btn.addEventListener('click', () => verifyAccount(btn.dataset.id, btn.dataset.role));
    });
    document.querySelectorAll('.reject-btn').forEach(btn => {
        btn.addEventListener('click', () => rejectAccount(btn.dataset.id));
    });
}

async function loadReports() {
    const rows = await apiRequest('/reviews/reports');

    if (!Array.isArray(rows) || rows.length === 0) {
        reportsTable.innerHTML = `
            <tr><td colspan="6" class="text-center text-muted py-4">لا توجد بلاغات سلامة غذاء حالياً.</td></tr>
        `;
        return;
    }

    reportsTable.innerHTML = rows.map(rep => `
        <tr>
            <td class="fw-bold">${rep.business_name}</td>
            <td>
                <div>${rep.reporter_name}</div>
                <small class="text-muted">${rep.reporter_phone}</small>
            </td>
            <td>${rep.comment}</td>
            <td><span class="fw-bold">${rep.compliance_points}</span></td>
            <td>
                ${rep.report_status === 'pending'
                    ? '<span class="badge bg-danger">قيد المراجعة</span>'
                    : '<span class="badge bg-success">تمت المعالجة</span>'
                }
            </td>
            <td>
                ${rep.report_status === 'pending' ? `
                    <div class="d-flex gap-1">
                        <button class="btn btn-outline-danger btn-sm resolve-btn" data-id="${rep.review_id}" data-deduct="10">
                            خصم 10 نقاط وإغلاق
                        </button>
                        <button class="btn btn-outline-secondary btn-sm resolve-btn" data-id="${rep.review_id}" data-deduct="0">
                            إغلاق بدون خصم
                        </button>
                    </div>
                ` : '<small class="text-muted">مغلق</small>'}
            </td>
        </tr>
    `).join('');

    document.querySelectorAll('.resolve-btn').forEach(btn => {
        btn.addEventListener('click', () => resolveReport(btn.dataset.id, Number(btn.dataset.deduct)));
    });
}

async function resolveReport(reviewId, deductPoints) {
    const data = await apiRequest(`/reviews/reports/${reviewId}/resolve`, 'PUT', {
        deduct_points: deductPoints
    });
    if (data.error) {
        showAlert(data.error, 'danger');
    } else {
        showAlert(data.message, 'success');
        loadAll();
    }
}

async function loadUsers() {
    const users = await apiRequest('/admin/users');

    if (!Array.isArray(users) || users.length === 0) {
        usersTable.innerHTML = `<tr><td colspan="6" class="text-center text-muted py-4">لا يوجد مستخدمون.</td></tr>`;
        return;
    }

    usersTable.innerHTML = users.map(u => `
        <tr>
            <td>#${u.user_id}</td>
            <td class="fw-bold">${u.full_name}</td>
            <td>${u.email}</td>
            <td>${formatRole(u.role)}</td>
            <td>
                ${u.is_verified
                    ? '<span class="badge bg-success">موثق</span>'
                    : '<span class="badge bg-warning text-dark">بانتظار التوثيق</span>'
                }
            </td>
            <td><span class="fw-bold">${u.compliance_points}</span></td>
        </tr>
    `).join('');
}

async function verifyAccount(userId, role) {
    const label = role === 'charity' ? 'هذه الجمعية الخيرية' : 'هذا الحساب';
    if (!confirm(`هل أنت متأكد من توثيق وتفعيل ${label}؟`)) return;

    const data = await apiRequest(`/admin/verify/${userId}`, 'PUT');
    if (data.error) {
        showAlert(data.error, 'danger');
    } else {
        showAlert(data.message, 'success');
        loadAll();
    }
}

async function rejectAccount(userId) {
    if (!confirm('هل أنت متأكد من رفض وحذف هذا الحساب؟')) return;
    const data = await apiRequest(`/admin/reject/${userId}`, 'DELETE');
    if (data.error) {
        showAlert(data.error, 'danger');
    } else {
        showAlert(data.message, 'warning');
        loadAll();
    }
}

function loadAll() {
    loadStats();
    loadPendingAccounts();
    loadReports();
    loadUsers();
}

document.getElementById('refreshBtn').addEventListener('click', loadAll);
document.getElementById('logoutBtn').addEventListener('click', () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = 'login.html';
});

loadAll();