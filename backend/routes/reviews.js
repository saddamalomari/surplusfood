const express = require('express');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

// 1. إضافة تقييم أو بلاغ سلامة غذاء (للمستهلكين والجمعيات)
router.post('/', authenticateToken, authorizeRoles('consumer', 'charity'), async (req, res) => {
    const { restaurant_id, rating, comment, is_report = false } = req.body;

    if (!restaurant_id) {
        return res.status(400).json({ error: 'معرّف المطعم مطلوب' });
    }

    const parsedRating = rating ? parseInt(rating, 10) : null;
    if (!is_report && (!parsedRating || parsedRating < 1 || parsedRating > 5)) {
        return res.status(400).json({ error: 'يرجى اختيار تقييم من 1 إلى 5 نجوم' });
    }

    if (is_report && (!comment || !comment.trim())) {
        return res.status(400).json({ error: 'يرجى كتابة تفاصيل البلاغ' });
    }

    try {
        const reportStatus = is_report ? 'pending' : 'none';
        await db.query(
            `INSERT INTO ratings_reports (user_id, restaurant_id, rating, comment, is_report, report_status)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [req.user.user_id, restaurant_id, parsedRating, comment ? comment.trim() : '', Boolean(is_report), reportStatus]
        );

        res.status(201).json({
            message: is_report
                ? 'تم إرسال البلاغ للإدارة بنجاح، سيتم مراجعته فوراً.'
                : 'شكراً لك! تم حفظ تقييمك بنجاح.'
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. جلب تقييمات مطعم محدد ومتوسط التقييم
router.get('/restaurant/:restaurantId', async (req, res) => {
    try {
        const [reviews] = await db.query(
            `SELECT rr.review_id, rr.rating, rr.comment, rr.created_at, u.full_name
             FROM ratings_reports rr
             JOIN users u ON rr.user_id = u.user_id
             WHERE rr.restaurant_id = ? AND rr.is_report = FALSE
             ORDER BY rr.created_at DESC`,
            [req.params.restaurantId]
        );

        const [[avgRow]] = await db.query(
            `SELECT ROUND(AVG(rating), 1) AS avg_rating, COUNT(*) AS total_reviews
             FROM ratings_reports
             WHERE restaurant_id = ? AND is_report = FALSE AND rating IS NOT NULL`,
            [req.params.restaurantId]
        );

        res.json({
            avg_rating: avgRow.avg_rating || 0,
            total_reviews: avgRow.total_reviews || 0,
            reviews
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 3. جلب جميع البلاغات (للإدارة فقط)
router.get('/reports', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT rr.review_id, rr.comment, rr.report_status, rr.created_at,
                    u.full_name AS reporter_name, u.phone AS reporter_phone,
                    r.restaurant_id, r.business_name, ru.user_id AS restaurant_user_id, ru.compliance_points
             FROM ratings_reports rr
             JOIN users u ON rr.user_id = u.user_id
             JOIN restaurants r ON rr.restaurant_id = r.restaurant_id
             JOIN users ru ON r.user_id = ru.user_id
             WHERE rr.is_report = TRUE
             ORDER BY FIELD(rr.report_status, 'pending', 'resolved'), rr.created_at DESC`
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 4. معالجة بلاغ مع خيار خصم نقاط الالتزام من المطعم (للإدارة فقط)
router.put('/reports/:reviewId/resolve', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { deduct_points = 0 } = req.body;
    const pointsToDeduct = Math.max(0, parseInt(deduct_points, 10) || 0);

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [rows] = await conn.query(
            `SELECT rr.review_id, rr.report_status, r.user_id AS restaurant_user_id
             FROM ratings_reports rr
             JOIN restaurants r ON rr.restaurant_id = r.restaurant_id
             WHERE rr.review_id = ? AND rr.is_report = TRUE FOR UPDATE`,
            [req.params.reviewId]
        );

        if (rows.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'البلاغ غير موجود' });
        }

        await conn.query(
            "UPDATE ratings_reports SET report_status = 'resolved' WHERE review_id = ?",
            [req.params.reviewId]
        );

        if (pointsToDeduct > 0) {
            await conn.query(
                'UPDATE users SET compliance_points = GREATEST(0, compliance_points - ?) WHERE user_id = ?',
                [pointsToDeduct, rows[0].restaurant_user_id]
            );
        }

        await conn.commit();
        res.json({
            message: pointsToDeduct > 0
                ? `تم إغلاق البلاغ وخصم ${pointsToDeduct} نقطة التزام من المطعم.`
                : 'تم إغلاق البلاغ بنجاح.'
        });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

module.exports = router;