const express = require('express');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

// 1. جلب جميع العروض النشطة مع متوسط تقييم المطعم وعدد التقييمات وحالة التخصيص لجمعية
router.get('/', async (req, res) => {
    const { offer_type, search } = req.query;

    let sql = `
        SELECT m.*, r.business_name, r.address,
               d.charity_id,
               CASE WHEN d.charity_id IS NOT NULL THEN 1 ELSE 0 END AS is_charity_exclusive,
               COALESCE((
                   SELECT ROUND(AVG(rr.rating), 1)
                   FROM ratings_reports rr
                   WHERE rr.restaurant_id = r.restaurant_id
                     AND rr.is_report = FALSE
                     AND rr.rating IS NOT NULL
               ), 0) AS avg_rating,
               (
                   SELECT COUNT(*)
                   FROM ratings_reports rr
                   WHERE rr.restaurant_id = r.restaurant_id
                     AND rr.is_report = FALSE
                     AND rr.rating IS NOT NULL
               ) AS total_reviews
        FROM meals m
        JOIN restaurants r ON m.restaurant_id = r.restaurant_id
        LEFT JOIN (
            SELECT meal_id, MIN(charity_id) AS charity_id
            FROM donations
            GROUP BY meal_id
        ) d ON d.meal_id = m.meal_id
        WHERE m.status = 'active'
          AND m.quantity_available > 0
          AND m.pickup_deadline > NOW()
    `;
    const params = [];

    if (offer_type && offer_type !== 'all') {
        sql += ' AND m.offer_type = ?';
        params.push(offer_type);
    }

    if (search && search.trim() !== '') {
        sql += ' AND (m.title LIKE ? OR m.description LIKE ? OR r.business_name LIKE ?)';
        const keyword = `%${search.trim()}%`;
        params.push(keyword, keyword, keyword);
    }

    sql += ' ORDER BY m.pickup_deadline ASC';

    try {
        const [rows] = await db.query(sql, params);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. إضافة عرض وجبة جديد (للمطاعم فقط)
router.post('/', authenticateToken, authorizeRoles('restaurant'), async (req, res) => {
    const {
        title, description, quantity_available,
        original_price, discounted_price, offer_type,
        prepared_at, storage_method, allergens, pickup_deadline
    } = req.body;

    if (!title || !quantity_available || !offer_type || !prepared_at || !storage_method || !pickup_deadline) {
        return res.status(400).json({ error: 'يرجى تعبئة جميع الحقول الأساسية وحقول سلامة الغذاء' });
    }

    const qty = Number(quantity_available);
    if (!Number.isFinite(qty) || qty <= 0) {
        return res.status(400).json({ error: 'الكمية المتاحة يجب أن تكون أكبر من صفر' });
    }

    try {
        const [restRows] = await db.query(
            'SELECT restaurant_id FROM restaurants WHERE user_id = ? LIMIT 1',
            [req.user.user_id]
        );
        if (restRows.length === 0) {
            return res.status(404).json({ error: 'لم يتم العثور على ملف المطعم' });
        }

        const restaurantId = restRows[0].restaurant_id;
        const [result] = await db.query(
            `INSERT INTO meals
            (restaurant_id, title, description, quantity_available, original_price, discounted_price, offer_type, prepared_at, storage_method, allergens, pickup_deadline)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                restaurantId, title, description || '', qty,
                original_price || 0, discounted_price || 0, offer_type,
                prepared_at, storage_method, allergens || 'لا يوجد', pickup_deadline
            ]
        );

        res.status(201).json({
            message: 'تم نشر العرض بنجاح',
            meal_id: result.insertId,
            restaurant_id: restaurantId
        });
    } catch (err) {
        if (err.code === 'ER_NO_REFERENCED_ROW_2') {
            return res.status(400).json({ error: 'معرّف المطعم غير مرتبط بملف صالح في جدول restaurants' });
        }
        res.status(500).json({ error: err.message });
    }
});

// 3. جلب وجبات المطعم الحالي فقط
router.get('/my-meals', authenticateToken, authorizeRoles('restaurant'), async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT m.* FROM meals m
             JOIN restaurants r ON m.restaurant_id = r.restaurant_id
             WHERE r.user_id = ? AND m.status <> 'deleted'
             ORDER BY m.created_at DESC`,
            [req.user.user_id]
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 4. حذف وجبة تابعة للمطعم الحالي
router.delete('/:id', authenticateToken, authorizeRoles('restaurant'), async (req, res) => {
    try {
        const [result] = await db.query(
            `DELETE m FROM meals m
             JOIN restaurants r ON m.restaurant_id = r.restaurant_id
             WHERE m.meal_id = ? AND r.user_id = ?`,
            [req.params.id, req.user.user_id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'الوجبة غير موجودة أو لا تملك صلاحية حذفها' });
        }
        res.json({ message: 'تم حذف العرض بنجاح' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;