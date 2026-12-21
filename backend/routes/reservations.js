const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

// 1. إنشاء حجز جديد وتوليد رمز QR (للمستهلكين)
router.post('/', authenticateToken, authorizeRoles('consumer'), async (req, res) => {
    const { meal_id, quantity = 1 } = req.body;
    const qty = parseInt(quantity, 10);

    if (!meal_id || isNaN(qty) || qty < 1) {
        return res.status(400).json({ error: 'بيانات الحجز غير صالحة' });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        // قفل الصف لمنع تضارب الحجوزات المتزامنة
        const [meals] = await conn.query(
            'SELECT * FROM meals WHERE meal_id = ? FOR UPDATE',
            [meal_id]
        );

        if (meals.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'العرض غير موجود' });
        }

        const meal = meals[0];

        // السماح بحجز التبرعات العامة، ومنع الحجز فقط إذا كان التبرع مخصصاً لجمعية محددة
        if (meal.offer_type === 'donation') {
            let isCharityExclusive = false;
            try {
                const [donRows] = await conn.query(
                    'SELECT charity_id FROM donations WHERE meal_id = ? AND charity_id IS NOT NULL LIMIT 1',
                    [meal_id]
                );
                isCharityExclusive = donRows.length > 0;
            } catch (_) {
                isCharityExclusive = false;
            }

            if (isCharityExclusive) {
                await conn.rollback();
                return res.status(403).json({ error: 'هذا العرض مخصص للتبرع للجمعيات الخيرية فقط' });
            }
        }

        if (meal.status !== 'active' || new Date(meal.pickup_deadline) <= new Date()) {
            await conn.rollback();
            return res.status(400).json({ error: 'انتهى وقت هذا العرض' });
        }

        if (meal.quantity_available < qty) {
            await conn.rollback();
            return res.status(400).json({ error: 'الكمية المطلوبة غير متوفرة حالياً' });
        }

        // خصم الكمية وتحديث حالة الوجبة إذا نفدت
        const newQty = meal.quantity_available - qty;
        const newStatus = newQty === 0 ? 'sold_out' : 'active';
   await conn.query(
    `UPDATE meals SET quantity_available = quantity_available + ?,
        status = CASE WHEN status = 'sold_out' THEN 'active' ELSE status END
     WHERE meal_id = ?`,
    [reservation.quantity, reservation.meal_id]
);

        // توليد كود QR فريد
        const qrToken = 'QR-RES-' + crypto.randomBytes(4).toString('hex').toUpperCase();

        // مهلة الاستلام (نفس آخر موعد للاستلام للعرض)
        const [resResult] = await conn.query(
            `INSERT INTO reservations (meal_id, consumer_id, quantity, qr_code_token, status, expires_at)
             VALUES (?, ?, ?, ?, 'reserved', ?)`,
            [meal_id, req.user.user_id, qty, qrToken, meal.pickup_deadline]
        );

        await conn.commit();
        res.status(201).json({
            message: 'تم الحجز بنجاح! يمكنك عرض رمز QR في صفحة حجوزاتي.',
            reservation_id: resResult.insertId,
            qr_code_token: qrToken
        });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// 2. جلب حجوزات المستهلك الحالي (مع restaurant_id للتقييم والبلاغ)
router.get('/my-reservations', authenticateToken, authorizeRoles('consumer'), async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT r.*, m.title, m.discounted_price, m.offer_type, m.pickup_deadline, m.restaurant_id,
                    rest.business_name, rest.address
             FROM reservations r
             JOIN meals m ON r.meal_id = m.meal_id
             JOIN restaurants rest ON m.restaurant_id = rest.restaurant_id
             WHERE r.consumer_id = ?
             ORDER BY r.reserved_at DESC`,
            [req.user.user_id]
        );

        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 3. إلغاء الحجز وإرجاع الكمية للمطعم
router.put('/:id/cancel', authenticateToken, authorizeRoles('consumer'), async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [rows] = await conn.query(
            'SELECT * FROM reservations WHERE reservation_id = ? AND consumer_id = ? FOR UPDATE',
            [req.params.id, req.user.user_id]
        );

        if (rows.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'الحجز غير موجود' });
        }

        const reservation = rows[0];
        if (reservation.status !== 'reserved') {
            await conn.rollback();
            return res.status(400).json({ error: 'لا يمكن إلغاء هذا الحجز في حالته الحالية' });
        }

        await conn.query(
            "UPDATE reservations SET status = 'cancelled' WHERE reservation_id = ?",
            [reservation.reservation_id]
        );

        await conn.query(
            "UPDATE meals SET quantity_available = quantity_available + ?, status = 'active' WHERE meal_id = ?",
            [reservation.quantity, reservation.meal_id]
        );

        await conn.commit();
        res.json({ message: 'تم إلغاء الحجز وإرجاع الكمية بنجاح' });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// 4. تأكيد الاستلام عبر رمز QR (يدعم حجوزات المستهلكين وتبرعات الجمعيات)
router.post('/verify-qr', authenticateToken, authorizeRoles('restaurant'), async (req, res) => {
    const { qr_code_token } = req.body;
    if (!qr_code_token || !qr_code_token.trim()) {
        return res.status(400).json({ error: 'يرجى إدخال أو مسح رمز QR' });
    }

    const token = qr_code_token.trim();

    try {
        // أولاً: البحث في حجوزات المستهلكين (QR-RES-...)
        const [resRows] = await db.query(
            `SELECT r.reservation_id, r.quantity, r.status, m.title, u.full_name AS customer_name, rest.user_id AS restaurant_user_id
             FROM reservations r
             JOIN meals m ON r.meal_id = m.meal_id
             JOIN users u ON r.consumer_id = u.user_id
             JOIN restaurants rest ON m.restaurant_id = rest.restaurant_id
             WHERE r.qr_code_token = ?`,
            [token]
        );

        if (resRows.length > 0) {
            const reservation = resRows[0];
            if (reservation.restaurant_user_id !== req.user.user_id) {
                return res.status(403).json({ error: 'هذا الرمز لا يتبع لمطعمك' });
            }
            if (reservation.status !== 'reserved') {
                return res.status(400).json({ error: `الحجز غير نشط (الحالة الحالية: ${reservation.status})` });
            }

            await db.query(
                "UPDATE reservations SET status = 'picked_up' WHERE reservation_id = ?",
                [reservation.reservation_id]
            );

            return res.json({
                message: `تم تأكيد تسليم حجز المستهلك (${reservation.customer_name}) — وجبة: ${reservation.title} (الكمية: ${reservation.quantity})`
            });
        }

        // ثانياً: البحث في تبرعات الجمعيات الخيرية (QR-DON-...)
        const [donRows] = await db.query(
            `SELECT d.donation_id, d.quantity, d.status, m.title, c.charity_name, rest.user_id AS restaurant_user_id
             FROM donations d
             JOIN meals m ON d.meal_id = m.meal_id
             JOIN charities c ON d.charity_id = c.charity_id
             JOIN restaurants rest ON m.restaurant_id = rest.restaurant_id
             WHERE d.qr_code_token = ?`,
            [token]
        );

        if (donRows.length > 0) {
            const donation = donRows[0];
            if (donation.restaurant_user_id !== req.user.user_id) {
                return res.status(403).json({ error: 'رمز التبرع هذا لا يتبع لمطعمك' });
            }
            if (donation.status !== 'claimed') {
                return res.status(400).json({ error: `التبرع غير نشط (الحالة الحالية: ${donation.status})` });
            }

            await db.query(
                "UPDATE donations SET status = 'picked_up' WHERE donation_id = ?",
                [donation.donation_id]
            );

            return res.json({
                message: `تم تأكيد تسليم التبرع للجمعية (${donation.charity_name}) — وجبة: ${donation.title} (الكمية: ${donation.quantity})`
            });
        }

        return res.status(404).json({ error: 'رمز QR غير صحيح أو غير موجود' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;