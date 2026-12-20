const CACHE_NAME = "surplus-food-pwa-v3";

const ASSETS_TO_CACHE = [
    "./",
    "./index.html",
    "./index.css",
    "./index.js",
    "./api.js",
    "./login.html",
    "./login.css",
    "./login.js",
    "./forecast.html",
    "./forecast.css",
    "./forecast.js",
    "./charity.html",
    "./charity.css",
    "./charity.js",
    "./manifest.json",
    "./icons/icon-192.png",
    "./icons/icon-512.png"
];

// تثبيت Service Worker وتخزين الملفات الأساسية
self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(async (cache) => {
            for (const asset of ASSETS_TO_CACHE) {
                try {
                    await cache.add(asset);
                } catch (error) {
                    console.warn("Cache skipped:", asset, error);
                }
            }
        })
    );

    self.skipWaiting();
});

// تفعيل النسخة الجديدة وحذف النسخ القديمة
self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys
                    .filter((key) => key !== CACHE_NAME)
                    .map((key) => caches.delete(key))
            )
        )
    );

    self.clients.claim();
});

// معالجة الطلبات
self.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);

    // تجاهل الطلبات غير التابعة لنفس الموقع
    if (url.origin !== self.location.origin) return;

    // تجاهل API حتى لا نخزن بيانات المستخدم أو الحجوزات
    if (url.pathname.includes("/api/")) return;

    // تجاهل الطلبات غير GET
    if (request.method !== "GET") return;

    const isCodeOrDoc =
        request.mode === "navigate" ||
        url.pathname.endsWith(".html") ||
        url.pathname.endsWith(".js") ||
        url.pathname.endsWith(".css");

    // صفحات HTML وملفات JS/CSS: الشبكة أولاً ثم الذاكرة المؤقتة
    if (isCodeOrDoc) {
        event.respondWith(
            fetch(request)
                .then((response) => {
                    if (response.ok) {
                        const copy = response.clone();
                        caches.open(CACHE_NAME).then((cache) => {
                            cache.put(request, copy);
                        });
                    }
                    return response;
                })
                .catch(async () => {
                    return (
                        await caches.match(request) ||
                        (request.mode === "navigate" ? await caches.match("./index.html") : null) ||
                        new Response("أنت غير متصل بالإنترنت", {
                            status: 503,
                            headers: {
                                "Content-Type": "text/plain; charset=utf-8"
                            }
                        })
                    );
                })
        );

        return;
    }

    // بقية الملفات الثابتة (الصور والـ manifest): الذاكرة المؤقتة أولاً
    event.respondWith(
        caches.match(request).then(async (cachedResponse) => {
            if (cachedResponse) return cachedResponse;

            try {
                const response = await fetch(request);

                if (response.ok) {
                    const copy = response.clone();
                    const cache = await caches.open(CACHE_NAME);
                    await cache.put(request, copy);
                }

                return response;
            } catch (error) {
                return new Response("الملف غير متاح دون اتصال", {
                    status: 503
                });
            }
        })
    );
});