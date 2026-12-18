const navActions = document.getElementById('navActions');
const mealsGrid = document.getElementById('mealsGrid');
const searchInput = document.getElementById('searchInput');
const offerTypeFilter = document.getElementById('offerTypeFilter');
const filterBtn = document.getElementById('filterBtn');
const offerCount = document.getElementById('offerCount');

const currentUser = JSON.parse(localStorage.getItem('user') || 'null');

// ---------- أدوات مساعدة ----------

// منع حقن HTML من بيانات الخادم (أسماء، عناوين، أوصاف)
function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function showToast(message, type = 'success') {
    const box = document.getElementById('toastBox');
    const el = document.createElement('div');
    el.className = `toast align-items-center text-bg-${type} border-0`;
    el.setAttribute('role', 'status');
    el.innerHTML = `<div class="d-flex"><div class="toast-body"></div>
        <button type="button" class="btn-close btn-close-white ms-2 m-auto" data-bs-dismiss="toast" aria-label="إغلاق"></button></div>`;
    el.querySelector('.toast-body').textContent = message;
    box.appendChild(el);
    const toast = new bootstrap.Toast(el, { delay: 3500 });
    el.addEventListener('hidden.bs.toast', () => el.remove());
    toast.show();
}

function isCharityOnlyMeal(meal) {
    if (!meal) return false;
    return Boolean(
        meal.charity_id ||
        meal.charity_only === true ||
        meal.charity_only === 1 ||
        meal.is_charity_exclusive === true ||
        meal.is_charity_exclusive === 1
    );
}

// ---------- 1. شريط التنقل حسب حالة المستخدم ودوره ----------
function renderNavbar() {
    if (!currentUser) {
        navActions.innerHTML = `
            <a href="login.html" class="btn btn-ghost btn-sm">دخول</a>
            <a href="register.html" class="btn btn-gold btn-sm">حساب جديد</a>
        `;
        return;
    }

    const links = {
        restaurant: ['restaurant.html', 'لوحة المطعم'],
        charity: ['charity.html', 'قسم التبرعات'],
        admin: ['admin.html', 'لوحة الإدارة']
    };
    const [href, label] = links[currentUser.role] || ['reservations.html', 'حجوزاتي'];

    navActions.innerHTML = `
        <span class="nav-welcome d-none d-md-inline">مرحباً، <strong id="welcomeName"></strong></span>
        <a href="${href}" class="btn btn-gold btn-sm">${label}</a>
        <button id="logoutBtn" class="btn btn-ghost btn-sm">خروج</button>
    `;
    document.getElementById('welcomeName').textContent = currentUser.full_name || '';

    document.getElementById('logoutBtn').addEventListener('click', () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.reload();
    });
}

// ---------- 2. شارة نوع العرض + تقييم المطعم ----------
function getOfferBadge(type) {
    const map = {
        discounted:   { text: 'خصم خاص',      icon: 'bi-tag-fill' },
        free:         { text: 'مجاني',         icon: 'bi-gift-fill' },
        surprise_bag: { text: 'صندوق مفاجأة', icon: 'bi-box2-heart-fill' },
        donation:     { text: 'تبرع خيري',    icon: 'bi-heart-fill' }
    };
    const item = map[type] || { text: type, icon: 'bi-circle-fill' };
    const cls = map[type] ? `offer-${type}` : 'offer-other';
    return `<span class="offer-badge ${cls}"><i class="bi ${item.icon}"></i>${esc(item.text)}</span>`;
}

function renderRatingBadge(avgRating, totalReviews) {
    const count = Number(totalReviews) || 0;
    if (count === 0) {
        return `<span class="rating-new">جديد</span>`;
    }
    return `
        <span class="rating-badge" title="متوسط تقييم المطعم">
            <i class="bi bi-star-fill" aria-hidden="true"></i>
            <span>${Number(avgRating).toFixed(1)}</span>
            <span class="rating-count">(${count})</span>
        </span>
    `;
}

// ---------- 3. الوقت المتبقي للاستلام ----------
const pad = (n) => String(n).padStart(2, '0');

function formatTimeLeft(deadlineStr) {
    const diff = new Date(deadlineStr) - new Date();
    if (isNaN(diff) || diff <= 0) return 'انتهى الوقت';
    const hrs = Math.floor(diff / (1000 * 60 * 60));
    const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const secs = Math.floor((diff % (1000 * 60)) / 1000);
    return `${hrs} س : ${pad(mins)} د : ${pad(secs)} ث`;
}

function isExpired(deadlineStr) {
    const diff = new Date(deadlineStr) - new Date();
    return isNaN(diff) || diff <= 0;
}

// ---------- 4. جلب وعرض الوجبات ----------
let mealsById = {};
let loadToken = 0;   // لتجاهل الردود القديمة عند تكرار البحث

function renderSkeleton() {
    mealsGrid.innerHTML = Array.from({ length: 6 }, () => `
        <div class="col-md-6 col-lg-4">
            <div class="meal-card placeholder-glow" aria-hidden="true">
                <span class="placeholder col-4 mb-3"></span>
                <span class="placeholder col-8 mb-2"></span>
                <span class="placeholder col-10 mb-4"></span>
                <span class="placeholder col-12 mb-3" style="height:4rem"></span>
                <span class="placeholder col-12" style="height:2.9rem"></span>
            </div>
        </div>`).join('');
}

function renderState(icon, title, text, withRetry) {
    mealsGrid.innerHTML = `
        <div class="col-12">
            <div class="state-box">
                <i class="bi ${icon}"></i>
                <h2>${esc(title)}</h2>
                <p class="mb-3">${esc(text)}</p>
                ${withRetry ? '<button id="retryBtn" class="btn btn-success fw-bold px-4">إعادة المحاولة</button>' : ''}
            </div>
        </div>`;
    const retry = document.getElementById('retryBtn');
    if (retry) retry.addEventListener('click', loadMeals);
}

async function loadMeals() {
    const myToken = ++loadToken;
    const params = new URLSearchParams();
    if (offerTypeFilter.value !== 'all') params.append('offer_type', offerTypeFilter.value);
    if (searchInput.value.trim()) params.append('search', searchInput.value.trim());

    renderSkeleton();
    offerCount.textContent = 'جاري تحميل العروض...';

    let meals;
    try {
        meals = await apiRequest(`/meals?${params.toString()}`);
    } catch (err) {
        meals = { error: 'network' };
    }
    if (myToken !== loadToken) return;

    if (!Array.isArray(meals)) {
        offerCount.textContent = 'تعذّر تحميل العروض';
        renderState('bi-wifi-off', 'تعذّر تحميل العروض', 'تحقق من اتصالك بالإنترنت ثم حاول مرة أخرى.', true);
        return;
    }

    mealsById = {};
    meals.forEach((m) => { mealsById[m.meal_id] = m; });

    if (meals.length === 0) {
        const filtered = params.toString() !== '';
        offerCount.textContent = 'لا توجد عروض الآن';
        renderState('bi-basket', filtered ? 'لا توجد نتائج مطابقة' : 'لا توجد عروض متاحة حالياً',
            filtered ? 'جرّب كلمة بحث أخرى أو نوع عرض مختلفاً.' : 'تُنشر العروض عادةً في نهاية اليوم، عُد لاحقاً.', false);
        return;
    }

    offerCount.textContent = `${meals.length} عرض متاح الآن`;

    mealsGrid.innerHTML = meals.map((meal) => {
        const isFree = meal.offer_type === 'free' || meal.offer_type === 'donation';
        const charityOnly = isCharityOnlyMeal(meal);
        const orig = Number(meal.original_price);
        const disc = Number(meal.discounted_price);
        const pct = !isFree && orig > disc && orig > 0 ? Math.round((1 - disc / orig) * 100) : 0;
        const qty = Number(meal.quantity_available);
        const soldOut = qty < 1;
        const expired = isExpired(meal.pickup_deadline);
        const label = charityOnly ? 'حجز التبرع للجمعية' : 'احجز الآن';

        return `
        <div class="col-md-6 col-lg-4">
            <article class="meal-card">
                <div class="meal-top">
                    ${getOfferBadge(meal.offer_type)}
                    <span class="countdown-badge" data-deadline="${esc(meal.pickup_deadline)}">
                        <i class="bi bi-clock"></i> <bdi class="countdown-text">${formatTimeLeft(meal.pickup_deadline)}</bdi>
                    </span>
                </div>

                <h3 class="meal-title">${esc(meal.title)}</h3>
                <div class="meal-meta">
                    <p class="meal-place"><i class="bi bi-shop"></i> ${esc(meal.business_name)} — ${esc(meal.address)}</p>
                    ${renderRatingBadge(meal.avg_rating, meal.total_reviews)}
                </div>
                <p class="meal-desc">${esc(meal.description || 'وجبة طازجة جاهزة للاستلام المباشر.')}</p>

                <div class="safety-box">
                    <div><strong>التخزين:</strong> ${esc(meal.storage_method)}</div>
                    <div><strong>الحساسية:</strong> ${esc(meal.allergens || 'لا يوجد')}</div>
                </div>

                <div class="mt-auto">
                    <div class="d-flex justify-content-between align-items-center mb-3">
                        <div>
                            ${isFree
                                ? `<span class="price-new">مجاناً</span>`
                                : `<span class="price-new">${disc.toFixed(2)} د.أ</span>
                                   <span class="price-old">${orig.toFixed(2)} د.أ</span>
                                   ${pct ? `<span class="discount-chip">وفّر ${pct}%</span>` : ''}`}
                        </div>
                        <span class="stock ${qty > 0 && qty <= 3 ? 'low' : ''}">${soldOut ? 'نفدت الكمية' : (qty <= 3 ? `آخر ${qty} فقط` : `المتبقي: ${qty}`)}</span>
                    </div>

                    <button class="btn btn-success w-100 fw-bold reserve-btn" data-id="${esc(meal.meal_id)}" data-type="${esc(meal.offer_type)}" ${soldOut || expired ? 'disabled' : ''}>
                        ${soldOut ? 'نفدت الكمية' : (expired ? 'انتهى وقت الاستلام' : label)}
                    </button>
                </div>
            </article>
        </div>`;
    }).join('');

    document.querySelectorAll('.reserve-btn').forEach((btn) => {
        btn.addEventListener('click', () => handleReserveClick(btn.dataset.id, btn.dataset.type));
    });
    tickCountdowns();
}

// ---------- 5. التعامل مع زر الحجز ----------
const reserveModalEl = document.getElementById('reserveModal');
const reserveModal = new bootstrap.Modal(reserveModalEl);
const qtyInput = document.getElementById('qtyInput');
const qtyHint = document.getElementById('qtyHint');
const modalAlert = document.getElementById('modalAlert');
const confirmBtn = document.getElementById('confirmReserveBtn');
let reserving = null;   // الوجبة الجاري حجزها

function handleReserveClick(mealId, offerType) {
    if (!currentUser) {
        showToast('يرجى تسجيل الدخول أولاً لإتمام الحجز.', 'dark');
        setTimeout(() => { window.location.href = 'login.html'; }, 1200);
        return;
    }

    const meal = mealsById[mealId];
    if (!meal) return;

    const charityOnly = isCharityOnlyMeal(meal);

    if (charityOnly) {
        if (currentUser.role === 'charity') {
            window.location.href = 'charity.html';   // الجمعيات تحجز من قسم التبرعات
        } else {
            showToast('هذا العرض مخصص للجمعيات الخيرية الموثقة فقط.', 'dark');
        }
        return;
    }

    if (currentUser.role !== 'consumer' && !(offerType === 'donation' && currentUser.role === 'charity')) {
        showToast('الحجز متاح لحسابات المستهلكين فقط.', 'dark');
        return;
    }

    const isFree = meal.offer_type === 'free' || meal.offer_type === 'donation';
    reserving = {
        id: Number(mealId),
        max: Math.max(1, Number(meal.quantity_available)),
        price: isFree ? 0 : Number(meal.discounted_price)
    };

    document.getElementById('modalMealTitle').textContent = meal.title;
    document.getElementById('modalMealPlace').textContent = `${meal.business_name} — ${meal.address}`;
    qtyInput.max = reserving.max;
    qtyInput.value = 1;
    qtyHint.textContent = `الحد الأقصى المتاح: ${reserving.max}`;
    modalAlert.classList.add('d-none');
    updateTotal();
    reserveModal.show();
}

function clampQty() {
    let v = parseInt(qtyInput.value, 10);
    if (isNaN(v) || v < 1) v = 1;
    if (v > reserving.max) v = reserving.max;
    qtyInput.value = v;
    return v;
}

function updateTotal() {
    const q = clampQty();
    document.getElementById('modalTotal').textContent = reserving.price === 0 ? 'مجاناً' : `${(q * reserving.price).toFixed(2)} د.أ`;
}

document.getElementById('qtyMinus').addEventListener('click', () => { qtyInput.value = Number(qtyInput.value) - 1; updateTotal(); });
document.getElementById('qtyPlus').addEventListener('click', () => { qtyInput.value = Number(qtyInput.value) + 1; updateTotal(); });
qtyInput.addEventListener('input', updateTotal);

confirmBtn.addEventListener('click', async () => {
    const qty = clampQty();
    modalAlert.classList.add('d-none');
    confirmBtn.disabled = true;
    confirmBtn.querySelector('.spinner-border').classList.remove('d-none');
    confirmBtn.querySelector('.btn-label').textContent = 'جارٍ الحجز...';

    const reset = () => {
        confirmBtn.disabled = false;
        confirmBtn.querySelector('.spinner-border').classList.add('d-none');
        confirmBtn.querySelector('.btn-label').textContent = 'تأكيد الحجز';
    };

    try {
        const data = await apiRequest('/reservations', 'POST', { meal_id: reserving.id, quantity: qty });
        if (!data || data.error) {
            modalAlert.textContent = (data && data.error) || 'تعذّر إتمام الحجز. حاول مرة أخرى.';
            modalAlert.classList.remove('d-none');
            reset();
            return;
        }
        reserveModal.hide();
        showToast(data.message || 'تم الحجز بنجاح.');
        setTimeout(() => { window.location.href = 'reservations.html'; }, 1200);
    } catch (err) {
        modalAlert.textContent = 'تعذّر الاتصال بالخادم. تأكد من اتصالك وحاول مجدداً.';
        modalAlert.classList.remove('d-none');
        reset();
    }
});

// ---------- 6. العدّاد التنازلي (تحديث النص فقط كل ثانية) ----------
function tickCountdowns() {
    document.querySelectorAll('.countdown-badge').forEach((el) => {
        const deadline = el.dataset.deadline;
        const diff = new Date(deadline) - new Date();
        el.querySelector('.countdown-text').textContent = formatTimeLeft(deadline);
        el.classList.toggle('urgent', diff > 0 && diff < 30 * 60 * 1000);
        if (diff <= 0 && !el.classList.contains('expired')) {
            el.classList.add('expired');
            const btn = el.closest('.meal-card').querySelector('.reserve-btn');
            if (btn && !btn.disabled) { btn.disabled = true; btn.textContent = 'انتهى وقت الاستلام'; }
        }
    });
}
setInterval(tickCountdowns, 1000);

// ---------- 7. الأحداث ----------
let searchTimer;
filterBtn.addEventListener('click', loadMeals);
offerTypeFilter.addEventListener('change', loadMeals);
searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadMeals, 450);   // بحث تلقائي بعد توقف الكتابة
});
searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { clearTimeout(searchTimer); loadMeals(); }
});

renderNavbar();
loadMeals();

// ---------- 8. تثبيت التطبيق PWA (معزول لتجنب تعارض النطاق مع index.html) ----------
(() => {
    if (window.__pwaInstallBound) return;
    window.__pwaInstallBound = true;

    window.__deferredInstallPrompt = window.__deferredInstallPrompt || null;

    let installAppBtn = document.getElementById('installAppBtn');
    if (!installAppBtn && navActions) {
        installAppBtn = document.createElement('button');
        installAppBtn.id = 'installAppBtn';
        installAppBtn.className = 'btn btn-gold btn-sm fw-bold';
        installAppBtn.innerHTML = '<i class="bi bi-download"></i> تثبيت التطبيق';
        installAppBtn.style.display = 'none';
        installAppBtn.type = 'button';
        navActions.appendChild(installAppBtn);
    }

    window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        window.__deferredInstallPrompt = event;
        if (installAppBtn) installAppBtn.style.display = 'inline-block';
    });

    if (installAppBtn) {
        installAppBtn.addEventListener('click', async () => {
            const promptEvent = window.__deferredInstallPrompt;
            if (!promptEvent) return;

            promptEvent.prompt();
            const result = await promptEvent.userChoice;

            if (result.outcome === 'accepted') {
                installAppBtn.style.display = 'none';
                showToast('تم طلب تثبيت التطبيق بنجاح.');
            }
            window.__deferredInstallPrompt = null;
        });
    }

    window.addEventListener('appinstalled', () => {
        if (installAppBtn) installAppBtn.style.display = 'none';
        showToast('أصبح تطبيق فائض الطعام مثبتاً على جهازك.');
    });

    if ('serviceWorker' in navigator) {
        window.addEventListener('load', async () => {
            try {
                await navigator.serviceWorker.register('./sw.js');
                console.log('PWA Service Worker registered successfully');
            } catch (error) {
                console.error('PWA registration failed:', error);
            }
        });
    }
})();