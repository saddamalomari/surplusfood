const roleSelect = document.getElementById('role');          // حقل مخفي يحمل قيمة نوع الحساب
const restFields = document.getElementById('restaurantFields');
const charFields = document.getElementById('charityFields');
const registerForm = document.getElementById('registerForm');
const alertBox = document.getElementById('alertBox');
const submitBtn = document.getElementById('submitBtn');
const reviewNote = document.getElementById('reviewNote');
const passwordInput = document.getElementById('password');
const confirmInput = document.getElementById('confirm_password');
const toggleBtn = document.getElementById('togglePassword');
const strengthBar = document.querySelector('.strength');
const strengthText = document.getElementById('strengthText');
const brandTitle = document.getElementById('brandTitle');
const brandPoints = document.getElementById('brandPoints');

// نص لوحة الهوية حسب نوع الحساب
const BRAND = {
    consumer: {
        title: 'وجبة جيدة بسعر أقل، وبدون هدر',
        points: ['تصفّح عروض نهاية اليوم القريبة منك.', 'احجز في ثوانٍ واستلم برمز QR.', 'وفّر مالك وساهم في إنقاذ الطعام.']
    },
    restaurant: {
        title: 'حوّل فائض اليوم إلى عائد وأثر',
        points: ['انشر الوجبات الزائدة خلال ثوانٍ.', 'استرد جزءاً من تكلفة الطعام بدل رميه.', 'تابع وجباتك المُنقذة في لوحة إحصاءات.']
    },
    charity: {
        title: 'تبرعات الطعام تصلك أولاً',
        points: ['إشعار فوري عند توفر تبرع جديد.', 'احجز الكميات واستلمها برمز QR.', 'وثّق ما استلمته ووزّعته على المحتاجين.']
    }
};

const roleInputs = document.querySelectorAll('input[name="roleChoice"]');

// الحقول المطلوبة لكل نوع حساب
const ROLE_FIELDS = {
    restaurant: ['business_name', 'address'],
    charity: ['charity_name', 'license_number']
};

function applyRole(value) {
    roleSelect.value = value;
    restFields.classList.toggle('d-none', value !== 'restaurant');
    charFields.classList.toggle('d-none', value !== 'charity');
    reviewNote.classList.toggle('d-none', value === 'consumer');

    // الحقول الخاصة بالنوع المختار فقط تكون إلزامية
    Object.entries(ROLE_FIELDS).forEach(([role, ids]) => {
        ids.forEach((id) => { document.getElementById(id).required = (role === value); });
    });

    // تحديث لوحة الهوية
    const b = BRAND[value];
    brandTitle.textContent = b.title;
    brandPoints.innerHTML = '';
    b.points.forEach((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        brandPoints.appendChild(li);
    });
}

roleInputs.forEach((input) => {
    input.addEventListener('change', () => applyRole(input.value));
});
applyRole(roleSelect.value);

function showAlert(type, message) {
    alertBox.className = `alert alert-${type}`;
    alertBox.textContent = message;
    alertBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function setLoading(isLoading) {
    submitBtn.disabled = isLoading;
    submitBtn.querySelector('.spinner-border').classList.toggle('d-none', !isLoading);
    submitBtn.querySelector('.btn-label').textContent = isLoading ? 'جارٍ إنشاء الحساب...' : 'إنشاء الحساب';
}

// إظهار / إخفاء كلمة المرور
toggleBtn.addEventListener('click', () => {
    const show = passwordInput.type === 'password';
    passwordInput.type = show ? 'text' : 'password';
    confirmInput.type = show ? 'text' : 'password';
    toggleBtn.setAttribute('aria-pressed', String(show));
    toggleBtn.setAttribute('aria-label', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
});

// قوة كلمة المرور
const LEVELS = ['', 'ضعيفة', 'مقبولة', 'جيدة', 'قوية'];
passwordInput.addEventListener('input', () => {
    const v = passwordInput.value;
    let score = 0;
    if (v.length >= 8) score++;
    if (/[a-z]/i.test(v) && /\d/.test(v)) score++;
    if (/[A-Z]/.test(v) && /[a-z]/.test(v)) score++;
    if (/[^A-Za-z0-9]/.test(v)) score++;
    if (v.length < 6) score = Math.min(score, 1);
    if (!v) score = 0;
    strengthBar.dataset.level = score;
    strengthText.textContent = v ? `قوة كلمة المرور: ${LEVELS[score] || 'ضعيفة'}` : 'يفضّل 8 خانات أو أكثر مع أرقام ورموز.';
    checkMatch();
});

// تطابق كلمتي المرور (تحقق في المتصفح فقط، ولا تُرسل كلمة التأكيد)
function checkMatch() {
    confirmInput.setCustomValidity(confirmInput.value && confirmInput.value !== passwordInput.value ? 'mismatch' : '');
}
confirmInput.addEventListener('input', checkMatch);

registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.className = 'alert d-none';
    checkMatch();

    if (!registerForm.checkValidity()) {
        registerForm.classList.add('was-validated');
        const firstInvalid = registerForm.querySelector(':invalid');
        if (firstInvalid) firstInvalid.focus();
        return;
    }

    const role = roleSelect.value;
    const val = (id) => document.getElementById(id).value.trim();
    const isRest = role === 'restaurant';
    const isChar = role === 'charity';

    const payload = {
        role,
        full_name: val('full_name'),
        email: val('email'),
        phone: val('phone'),
        password: passwordInput.value,
        business_name: isRest ? val('business_name') : '',
        address: isRest ? val('address') : '',
        charity_name: isChar ? val('charity_name') : '',
        license_number: isChar ? val('license_number') : ''
    };

    setLoading(true);
    try {
        const data = await apiRequest('/auth/register', 'POST', payload);

        if (!data || data.error) {
            showAlert('danger', (data && data.error) || 'تعذّر إنشاء الحساب. راجع البيانات وحاول مرة أخرى.');
            setLoading(false);
            return;
        }

        showAlert('success', data.message || 'تم إنشاء الحساب بنجاح.');
        setTimeout(() => {
            window.location.href = 'login.html';
        }, 1500);
    } catch (err) {
        showAlert('danger', 'تعذّر الاتصال بالخادم. تأكد من اتصالك بالإنترنت وحاول مجدداً.');
        setLoading(false);
    }
});