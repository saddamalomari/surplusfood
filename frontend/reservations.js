const currentUser = JSON.parse(localStorage.getItem('user') || 'null');
const token = localStorage.getItem('token');

if (!token || !currentUser || currentUser.role !== 'consumer') {
    alert('هذه الصفحة مخصصة لحسابات المستهلكين فقط.');
    window.location.href = 'login.html';
}

const reservationsGrid = document.getElementById('reservationsGrid');
const alertBox = document.getElementById('alertBox');
const reviewModal = new bootstrap.Modal(document.getElementById('reviewModal'));

function showAlert(message, type = 'success') {
    alertBox.className = `alert alert-${type}`;
    alertBox.textContent = message;
    setTimeout(() => alertBox.classList.add('d-none'), 4000);
}

function getStatusBadge(status) {
    const map = {
        reserved: { text: 'بانتظار الاستلام', cls: 'bg-warning text-dark' },
        picked_up: { text: 'تم الاستلام', cls: 'bg-success' },
        cancelled: { text: 'ملغى', cls: 'bg-secondary' },
        expired: { text: 'منتهي المهلة', cls: 'bg-danger' }
    };
    const item = map[status] || { text: status, cls: 'bg-dark' };
    return `<span class="badge ${item.cls}">${item.text}</span>`;
}

async function loadReservations() {
    const items = await apiRequest('/reservations/my-reservations');

    if (!Array.isArray(items) || items.length === 0) {
        reservationsGrid.innerHTML = `
            <div class="col-12 text-center py-5 text-muted">
                لا توجد لديك أي حجوزات حالياً. <a href="index.html" class="text-success fw-bold">تصفح العروض الآن</a>
            </div>
        `;
        return;
    }

    reservationsGrid.innerHTML = items.map(item => `
        <div class="col-md-6 col-lg-4">
            <div class="card reservation-card shadow-sm h-100 p-3 d-flex flex-column">
                <div class="d-flex justify-content-between align-items-center mb-2">
                    ${getStatusBadge(item.status)}
                    <small class="text-muted">#${item.reservation_id}</small>
                </div>

                <h5 class="fw-bold mb-1">${item.title}</h5>
                <p class="text-muted small mb-2">
                    <i class="bi bi-shop"></i> ${item.business_name} — ${item.address}
                </p>

                <div class="small mb-3">
                    <div><strong>الكمية:</strong> ${item.quantity}</div>
                    <div><strong>الإجمالي:</strong> ${Number(item.discounted_price * item.quantity).toFixed(2)} د.أ</div>
                    <div><strong>آخر موعد للاستلام:</strong> ${new Date(item.expires_at).toLocaleString('ar-JO')}</div>
                </div>

                ${item.status === 'reserved' ? `
                    <div class="text-center my-2">
                        <div class="qr-box">
                            <div id="qr-${item.reservation_id}"></div>
                            <span class="qr-token-text mt-2">${item.qr_code_token}</span>
                        </div>
                    </div>
                    <button class="btn btn-outline-danger btn-sm w-100 mt-auto cancel-btn" data-id="${item.reservation_id}">
                        <i class="bi bi-x-circle"></i> إلغاء الحجز
                    </button>
                ` : item.status === 'picked_up' ? `
                    <div class="mt-auto pt-2 border-top d-flex gap-2">
                        <button class="btn btn-outline-success btn-sm flex-fill open-review-btn"
                                data-rest-id="${item.restaurant_id}" data-rest-name="${item.business_name}" data-report="false">
                            <i class="bi bi-star-fill"></i> تقييم
                        </button>
                        <button class="btn btn-outline-danger btn-sm flex-fill open-review-btn"
                                data-rest-id="${item.restaurant_id}" data-rest-name="${item.business_name}" data-report="true">
                            <i class="bi bi-flag-fill"></i> إبلاغ
                        </button>
                    </div>
                ` : `
                    <div class="text-center text-muted small mt-auto pt-2 border-top">
                        الكود: <span class="font-monospace">${item.qr_code_token}</span>
                    </div>
                `}
            </div>
        </div>
    `).join('');

    items.forEach(item => {
        if (item.status === 'reserved') {
            const qrContainer = document.getElementById(`qr-${item.reservation_id}`);
            if (qrContainer) {
                new QRCode(qrContainer, {
                    text: item.qr_code_token,
                    width: 130,
                    height: 130
                });
            }
        }
    });

    document.querySelectorAll('.cancel-btn').forEach(btn => {
        btn.addEventListener('click', () => cancelReservation(btn.dataset.id));
    });

    document.querySelectorAll('.open-review-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const isReport = btn.dataset.report === 'true';
            document.getElementById('reviewRestaurantId').value = btn.dataset.restId;
            document.getElementById('reviewIsReport').value = isReport ? 'true' : 'false';
            document.getElementById('reviewComment').value = '';

            document.getElementById('reviewModalTitle').textContent = isReport
                ? `إبلاغ عن سلامة الغذاء — ${btn.dataset.restName}`
                : `تقييم المطعم — ${btn.dataset.restName}`;
            document.getElementById('ratingField').classList.toggle('d-none', isReport);
            document.getElementById('commentLabel').textContent = isReport ? 'تفاصيل البلاغ (إلزامي)' : 'تعليقك (اختياري)';
            document.getElementById('reviewSubmitBtn').className = isReport ? 'btn btn-danger fw-bold' : 'btn btn-success fw-bold';
            document.getElementById('reviewSubmitBtn').textContent = isReport ? 'إرسال البلاغ' : 'حفظ التقييم';

            reviewModal.show();
        });
    });
}

document.getElementById('reviewForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const isReport = document.getElementById('reviewIsReport').value === 'true';
    const payload = {
        restaurant_id: Number(document.getElementById('reviewRestaurantId').value),
        is_report: isReport,
        rating: isReport ? null : Number(document.getElementById('reviewRating').value),
        comment: document.getElementById('reviewComment').value.trim()
    };

    const data = await apiRequest('/reviews', 'POST', payload);
    if (data.error) {
        showAlert(data.error, 'danger');
    } else {
        reviewModal.hide();
        showAlert(data.message, 'success');
    }
});

async function cancelReservation(id) {
    if (!confirm('هل أنت متأكد من إلغاء الحجز؟')) return;
    const data = await apiRequest(`/reservations/${id}/cancel`, 'PUT');
    if (data.error) {
        showAlert(data.error, 'danger');
    } else {
        showAlert(data.message, 'success');
        loadReservations();
    }
}

document.getElementById('logoutBtn').addEventListener('click', () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = 'login.html';
});

loadReservations();