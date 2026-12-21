const loginForm = document.getElementById('loginForm');
const alertBox = document.getElementById('alertBox');
const emailInput = document.getElementById('email');
const passwordInput = document.getElementById('password');
const submitBtn = document.getElementById('submitBtn');
const toggleBtn = document.getElementById('togglePassword');
const rememberBox = document.getElementById('rememberMe');
const capsHint = document.getElementById('capsHint');

// استرجاع البريد المحفوظ (البريد فقط، وليس كلمة المرور)
try {
    const savedEmail = localStorage.getItem('rememberedEmail');
    if (savedEmail) {
        emailInput.value = savedEmail;
        rememberBox.checked = true;
        passwordInput.focus();
    }
} catch (_) { /* التخزين غير متاح */ }

function showAlert(type, message) {
    alertBox.className = `alert alert-${type}`;
    alertBox.textContent = message;
}

function setLoading(isLoading) {
    submitBtn.disabled = isLoading;
    submitBtn.querySelector('.spinner-border').classList.toggle('d-none', !isLoading);
    submitBtn.querySelector('.btn-label').textContent = isLoading ? 'جارٍ تسجيل الدخول...' : 'دخول';
}

// إظهار / إخفاء كلمة المرور
toggleBtn.addEventListener('click', () => {
    const show = passwordInput.type === 'password';
    passwordInput.type = show ? 'text' : 'password';
    toggleBtn.setAttribute('aria-pressed', String(show));
    toggleBtn.setAttribute('aria-label', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
});

// تنبيه Caps Lock
passwordInput.addEventListener('keyup', (e) => {
    capsHint.classList.toggle('d-none', !e.getModifierState('CapsLock'));
});
passwordInput.addEventListener('blur', () => capsHint.classList.add('d-none'));

loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.className = 'alert d-none';

    // التحقق من الحقول قبل الإرسال
    if (!loginForm.checkValidity()) {
        loginForm.classList.add('was-validated');
        return;
    }

    setLoading(true);
    try {
        const data = await apiRequest('/auth/login', 'POST', {
            email: emailInput.value.trim(),
            password: passwordInput.value
        });

        if (!data || data.error) {
            showAlert('danger', (data && data.error) || 'تعذّر تسجيل الدخول. تحقق من بياناتك وحاول مرة أخرى.');
            setLoading(false);
            return;
        }

        localStorage.setItem('token', data.token);
        localStorage.setItem('user', JSON.stringify(data.user));

        if (rememberBox.checked) {
            localStorage.setItem('rememberedEmail', emailInput.value.trim());
        } else {
            localStorage.removeItem('rememberedEmail');
        }

        showAlert('success', 'تم تسجيل الدخول بنجاح، جارٍ تحويلك...');
        setTimeout(() => {
            window.location.href = 'index.html';
        }, 400);
    } catch (err) {
        showAlert('danger', 'تعذّر الاتصال بالخادم. تأكد من اتصالك بالإنترنت وحاول مجدداً.');
        setLoading(false);
    }
});