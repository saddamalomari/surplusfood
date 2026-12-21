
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

// --------------------------------------------------
// Middleware
// --------------------------------------------------

const corsOptions = {
    origin(origin, callback) {
        // Allow requests without Origin, such as server-to-server/health checks.
        if (!origin) {
            return callback(null, true);
        }

        if (allowedOrigins.has(origin)) {
            return callback(null, true);
        }

        // Do not allow every Netlify subdomain.
        return callback(null, false);
    },

    credentials: false,

    methods: [
        'GET',
        'POST',
        'PUT',
        'PATCH',
        'DELETE',
        'OPTIONS'
    ],

    allowedHeaders: [
        'Content-Type',
        'Authorization'
    ],

    optionsSuccessStatus: 204
};

app.use(cors(corsOptions));
app.use(express.json({ limit: '10kb' }));

app.use(
    '/uploads',
    express.static('uploads', {
        dotfiles: 'deny',
        index: false
    })
);

// --------------------------------------------------
// Health check
// --------------------------------------------------

app.get('/api/health', async (req, res) => {
    try {
        await db.query('SELECT 1');

        return res.status(200).json({
            status: 'ok',
            message: 'Backend and database are connected.'
        });
    } catch (error) {
        console.error('Health check failed:', error);

        return res.status(500).json({
            status: 'error',
            message: 'Database connection failed.'
        });
    }
});

// --------------------------------------------------
// API routes
// --------------------------------------------------

app.use('/api/auth', authRoutes);
app.use('/api/meals', mealsRoutes);
app.use('/api/reservations', reservationsRoutes);
app.use('/api/donations', donationsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/reviews', reviewsRoutes);
app.use('/api/forecast', forecastRoutes);

// --------------------------------------------------
// Auto expiry cleanup
// --------------------------------------------------

let isCleanupRunning = false;

async function runAutoExpiryCleanup() {
    if (isCleanupRunning) {
        return;
    }

    isCleanupRunning = true;

    let conn;

    try {
        conn = await db.getConnection();

        await conn.beginTransaction();

        // Lock expired reservations to prevent concurrent processing
        // within this database transaction.
        const [expiredReservations] = await conn.query(
            `SELECT reservation_id, meal_id, quantity
             FROM reservations
             WHERE status = 'reserved'
               AND expires_at <= NOW()
             FOR UPDATE`
        );

        for (const reservation of expiredReservations) {
            await conn.query(
                `UPDATE reservations
                 SET status = 'expired'
                 WHERE reservation_id = ?
                   AND status = 'reserved'`,
                [reservation.reservation_id]
            );

            // Return reserved quantity only while the meal pickup deadline
            // is still valid. Do not automatically reactivate its status:
            // the meal may have been manually disabled by its provider/admin.
            await conn.query(
                `UPDATE meals
                 SET quantity_available = quantity_available + ?
                 WHERE meal_id = ?
                   AND pickup_deadline > NOW()`,
                [
                    reservation.quantity,
                    reservation.meal_id
                ]
            );
        }

        // Expire active meals whose pickup deadline has passed.
        await conn.query(
            `UPDATE meals
             SET status = 'expired'
             WHERE status = 'active'
               AND pickup_deadline <= NOW()`
        );

        await conn.commit();

        if (expiredReservations.length > 0) {
            console.log(
                `Auto cleanup completed: ${expiredReservations.length} expired reservations processed.`
            );
        }
    } catch (error) {
        if (conn) {
            try {
                await conn.rollback();
            } catch (rollbackError) {
                console.error('Cleanup rollback failed:', rollbackError);
            }
        }

        console.error('Auto-expiry cleanup failed:', error);
    } finally {
        if (conn) {
            conn.release();
        }

        isCleanupRunning = false;
    }
}

// --------------------------------------------------
// 404 handler
// --------------------------------------------------

app.use((req, res) => {
    return res.status(404).json({
        success: false,
        message: 'API endpoint not found.'
    });
});

// --------------------------------------------------
// Central error handler
// --------------------------------------------------

app.use((error, req, res, next) => {
    console.error('Unhandled server error:', error);

    if (res.headersSent) {
        return next(error);
    }

    const statusCode =
        Number.isInteger(error.status) &&
        error.status >= 400 &&
        error.status < 600
            ? error.status
            : 500;

    return res.status(statusCode).json({
        success: false,
        message: statusCode === 500
            ? 'حدث خطأ داخلي في الخادم.'
            : error.message
    });
});

// --------------------------------------------------
// Start server
// --------------------------------------------------

const PORT = Number(process.env.PORT) || 3000;

const server = app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);

    // Run once at startup, then every minute.
    runAutoExpiryCleanup();
});

const cleanupInterval = setInterval(
    runAutoExpiryCleanup,
    60 * 1000
);

// Avoid keeping the process alive only because of this timer.
if (typeof cleanupInterval.unref === 'function') {
    cleanupInterval.unref();
}

// --------------------------------------------------
// Graceful shutdown
// --------------------------------------------------

async function shutdown(signal) {
    console.log(`${signal} received. Shutting down server...`);

    clearInterval(cleanupInterval);

    server.close(async () => {
        try {
            if (typeof db.end === 'function') {
                await db.end();
            }
        } catch (error) {
            console.error('Database shutdown error:', error);
        }

        process.exit(0);
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
