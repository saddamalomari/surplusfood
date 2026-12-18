const express = require('express');
const cors = require('cors');
require('dotenv').config();
const db = require('./config/db');

const authRoutes = require('./routes/auth');
const mealsRoutes = require('./routes/meals');
const reservationsRoutes = require('./routes/reservations');
const donationsRoutes = require('./routes/donations');
const adminRoutes = require('./routes/admin');
const reviewsRoutes = require('./routes/reviews');
const forecastRoutes = require('./routes/forecast');

const app = express();

const allowedOrigins = new Set([
    'https://smartjo.online',
    'https://www.smartjo.online',
    'https://reliable-panda-9a9eac.netlify.app',
    'http://localhost:3000',
    'http://localhost:5500',
    'http://127.0.0.1:5500'
]);

const corsOptions = {
    origin(origin, callback) {
        if (!origin) return callback(null, true);
        const isNetlifyPreview = /^https:\/\/[a-z0-9-]+--[a-z0-9-]+\.netlify\.app$/i.test(origin);
        if (allowedOrigins.has(origin) || origin.endsWith('.netlify.app') || isNetlifyPreview) {
            return callback(null, true);
        }
        return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json());
app.use('/uploads', express.static('uploads'));

// اختبار حالة الخادم وقاعدة البيانات
app.get('/api/health', async (req, res) => {
    try {
        await db.query('SELECT 1');
        res.json({ status: 'ok', message: 'Backend & TiDB/MySQL are connected!' });
    } catch (err) {
        res.status(500).json({ status: 'error', error: err.message });
    }
});

// مسارات الـ API
app.use('/api/auth', authRoutes);
app.use('/api/meals', mealsRoutes);
app.use('/api/reservations', reservationsRoutes);
app.use('/api/donations', donationsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/reviews', reviewsRoutes);
app.use('/api/forecast', forecastRoutes);

// مهمة تلقائية تعمل كل دقيقة لإغلاق الحجوزات والوجبات المنتهية
let isCleanupRunning = false;

async function runAutoExpiryCleanup() {
    if (isCleanupRunning) return;
    isCleanupRunning = true;

    let conn;
    try {
        conn = await db.getConnection();
        await conn.beginTransaction();

        // 1. جلب الحجوزات المنتهية التي لم تُستلم
        const [expiredRes] = await conn.query(
            "SELECT reservation_id, meal_id, quantity FROM reservations WHERE status = 'reserved' AND expires_at <= NOW() FOR UPDATE"
        );

        for (const item of expiredRes) {
            await conn.query(
                "UPDATE reservations SET status = 'expired' WHERE reservation_id = ?",
                [item.reservation_id]
            );
            // إرجاع الكمية للوجبة فقط إذا كان موعد استلامها ما زال سارياً
            await conn.query(
                "UPDATE meals SET quantity_available = quantity_available + ?, status = 'active' WHERE meal_id = ? AND pickup_deadline > NOW()",
                [item.quantity, item.meal_id]
            );
        }

        // 2. تحديث حالة الوجبات التي انتهى موعد استلامها
        await conn.query(
            "UPDATE meals SET status = 'expired' WHERE status = 'active' AND pickup_deadline <= NOW()"
        );

        await conn.commit();
    } catch (err) {
        if (conn) {
            try {
                await conn.rollback();
            } catch (_) {
                // تجاهل خطأ التراجع إذا انقطع الاتصال
            }
        }
        console.error('Auto-expiry cleanup error:', err.message);
    } finally {
        if (conn) conn.release();
        isCleanupRunning = false;
    }
}

setInterval(runAutoExpiryCleanup, 60 * 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});