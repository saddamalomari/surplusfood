
const API_BASE = 'https://surplusfood-qcr7.onrender.com/api';

/**
 * Central API request handler.
 * Supports JSON responses and safely reports HTTP/network errors.
 */
async function apiRequest(endpoint, method = 'GET', body = null) {
    const token = localStorage.getItem('token');

    const headers = {
        Accept: 'application/json'
    };

    if (body !== null && body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }

    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const options = {
        method: method.toUpperCase(),
        headers
    };

    if (body !== null && body !== undefined) {
        options.body = JSON.stringify(body);
    }

    let response;

    try {
        response = await fetch(`${API_BASE}${endpoint}`, options);
    } catch (error) {
        console.error('API network error:', error);
        throw new Error('تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت وحاول مرة أخرى.');
    }

    let data = null;
    const contentType = response.headers.get('content-type') || '';

    try {
        if (contentType.includes('application/json')) {
            data = await response.json();
        } else {
            const text = await response.text();
            data = text ? { message: text } : null;
        }
    } catch (error) {
        console.error('API response parsing error:', error);
        throw new Error('استجابة الخادم غير صالحة.');
    }

    if (!response.ok) {
        const message =
            data && typeof data === 'object'
                ? data.message || data.error || `حدث خطأ (${response.status})`
                : `حدث خطأ أثناء تنفيذ الطلب (${response.status})`;

        const error = new Error(message);
        error.status = response.status;
        error.data = data;

        if (response.status === 401) {
            // Do not automatically log out here.
            // Some pages may need to handle unauthorized requests differently.
            console.warn('Unauthorized API request.');
        }

        throw error;
    }

    return data;
}

/**
 * Register service worker after the page has loaded.
 */
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker
            .register('./sw.js')
            .catch((error) => {
                console.error('Service worker registration failed:', error);
            });
    });
}
