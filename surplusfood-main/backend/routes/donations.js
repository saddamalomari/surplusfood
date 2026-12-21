const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

// 1. جلب عروض التبرعات المتاحة حالياً (للجمعيات الخيرية)
router.get('/available', authenticateToken, authorizeRoles('charity'), async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT m.*, r.business_name, r.address
             FROM meals m
             JOIN restaurants r ON m.restaurant_id = r.restaurant_id
             WHERE m.offer_type = 'donation'
               AND m.status = 'active'
               AND m.quantity_available > 0
               AND m.pickup_deadline > NOW()
             ORDER BY m.pickup_deadline ASC`
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. حجز كمية تبرع وتوليد رمز QR (للجمعيات الخيرية)
router.post('/claim', authenticateToken, authorizeRoles('charity'), async (req, res) => {
    const { meal_id, quantity } = req.body;
    const qty = parseInt(quantity, 10);

    if (!meal_id || isNaN(qty) || qty < 1) {
        return res.status(400).json({ error: 'يرجى تحديد كمية صالحة' });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        // جلب ملف الجمعية الخيرية والتحقق من توثيق الحساب من قِبل الإدارة
        const [charities] = await conn.query(
            `SELECT c.charity_id, u.is_verified
             FROM charities c
             JOIN users u ON c.user_id = u.user_id
             WHERE c.user_id = ?`,
            [req.user.user_id]
        );

        if (charities.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'لم يتم العثور على ملف الجمعية الخيرية' });
        }

        if (!charities[0].is_verified) {
            await conn.rollback();
            return res.status(403).json({
                error: 'حساب الجمعية قيد المراجعة والتوثيق من قِبل الإدارة، ولا يمكن حجز التبرعات قبل توثيقه',
                is_verified: 0
            });
        }

        const charityId = charities[0].charity_id;

        // التحقق من العرض وقفل الصف
        const [meals] = await conn.query(
            "SELECT * FROM meals WHERE meal_id = ? AND offer_type = 'donation' FOR UPDATE",
            [meal_id]
        );
        if (meals.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'عرض التبرع غير موجود' });
        }

        const meal = meals[0];
        if (meal.status !== 'active' || new Date(meal.pickup_deadline) <= new Date()) {
            await conn.rollback();
            return res.status(400).json({ error: 'انتهى وقت هذا التبرع' });
        }
        if (meal.quantity_available < qty) {
            await conn.rollback();
            return res.status(400).json({ error: 'الكمية المطلوبة أكبر من المتاح حالياً' });
        }

        // خصم الكمية وتحديث الحالة
        const newQty = meal.quantity_available - qty;
        const newStatus = newQty === 0 ? 'sold_out' : 'active';
        await conn.query(
            'UPDATE meals SET quantity_available = ?, status = ? WHERE meal_id = ?',
            [newQty, newStatus, meal_id]
        );

        // توليد رمز QR خاص بالتبرع
        const qrToken = 'QR-DON-' + crypto.randomBytes(4).toString('hex').toUpperCase();

        const [donResult] = await conn.query(
            `INSERT INTO donations (meal_id, charity_id, quantity, qr_code_token, status)
             VALUES (?, ?, ?, ?, 'claimed')`,
            [meal_id, charityId, qty, qrToken]
        );

        await conn.commit();
        res.status(201).json({
            message: 'تم حجز التبرع بنجاح! اعرض رمز QR للمطعم عند الاستلام.',
            donation_id: donResult.insertId,
            qr_code_token: qrToken
        });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// 3. جلب سجل تبرعات الجمعية الحالية
router.get('/my-donations', authenticateToken, authorizeRoles('charity'), async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT d.*, m.title, m.pickup_deadline, m.storage_method,
                    r.business_name, r.address
             FROM donations d
             JOIN charities c ON d.charity_id = c.charity_id
             JOIN meals m ON d.meal_id = m.meal_id
             JOIN restaurants r ON m.restaurant_id = r.restaurant_id
             WHERE c.user_id = ?
             ORDER BY d.claimed_at DESC`,
            [req.user.user_id]
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 4. إلغاء حجز التبرع وإرجاع الكمية
router.put('/:id/cancel', authenticateToken, authorizeRoles('charity'), async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [rows] = await conn.query(
            `SELECT d.* FROM donations d
             JOIN charities c ON d.charity_id = c.charity_id
             WHERE d.donation_id = ? AND c.user_id = ? FOR UPDATE`,
            [req.params.id, req.user.user_id]
        );

        if (rows.length === 0) {
            await conn.rollback();
            return res.status(404).json({ error: 'التبرع غير موجود' });
        }

        const donation = rows[0];
        if (donation.status !== 'claimed') {
            await conn.rollback();
            return res.status(400).json({ error: 'لا يمكن إلغاء هذا التبرع في حالته الحالية' });
        }

        await conn.query(
            "UPDATE donations SET status = 'cancelled' WHERE donation_id = ?",
            [donation.donation_id]
        );
        await conn.query(
            "UPDATE meals SET quantity_available = quantity_available + ?, status = 'active' WHERE meal_id = ?",
            [donation.quantity, donation.meal_id]
        );

        await conn.commit();
        res.json({ message: 'تم إلغاء حجز التبرع وإرجاع الكمية بنجاح' });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

module.exports = router;