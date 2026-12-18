const express = require('express');
const db = require('../config/db');
const { authenticateToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

// حماية جميع مسارات الإدارة لتكون للمدير (admin) فقط
router.use(authenticateToken, authorizeRoles('admin'));

// 1. جلب إحصاءات المنصة والأثر البيئي
router.get('/stats', async (req, res) => {
    try {
        const [[resMeals]] = await db.query(
            "SELECT COALESCE(SUM(quantity), 0) AS total FROM reservations WHERE status = 'picked_up'"
        );
        const [[donMeals]] = await db.query(
            "SELECT COALESCE(SUM(quantity), 0) AS total FROM donations WHERE status = 'picked_up'"
        );
        const [[restaurantsCount]] = await db.query(
            "SELECT COUNT(*) AS total FROM users WHERE role = 'restaurant' AND is_verified = TRUE"
        );
        const [[charitiesCount]] = await db.query(
            "SELECT COUNT(*) AS total FROM users WHERE role = 'charity' AND is_verified = TRUE"
        );
        const [[consumersCount]] = await db.query(
            "SELECT COUNT(*) AS total FROM users WHERE role = 'consumer'"
        );
        const [[pendingCount]] = await db.query(
            "SELECT COUNT(*) AS total FROM users WHERE role IN ('restaurant', 'charity') AND is_verified = FALSE"
        );

        const totalRescuedMeals = Number(resMeals.total) + Number(donMeals.total);
        // معامل تقديري: إنقاذ وجبة واحدة يجنّب نحو 2.5 كغم من انبعاثات CO2
        const co2AvoidedKg = Number((totalRescuedMeals * 2.5).toFixed(1));

        res.json({
            total_rescued_meals: totalRescuedMeals,
            co2_avoided_kg: co2AvoidedKg,
            verified_restaurants: restaurantsCount.total,
            verified_charities: charitiesCount.total,
            total_consumers: consumersCount.total,
            pending_verifications: pendingCount.total
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. جلب الحسابات بانتظار التوثيق (مطاعم وجمعيات)
router.get('/pending-accounts', async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT u.user_id, u.full_name, u.email, u.phone, u.role, u.created_at,
                    r.business_name, r.address,
                    c.charity_name, c.license_number
             FROM users u
             LEFT JOIN restaurants r ON u.user_id = r.user_id
             LEFT JOIN charities c ON u.user_id = c.user_id
             WHERE u.role IN ('restaurant', 'charity') AND u.is_verified = FALSE
             ORDER BY u.created_at DESC`
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 3. توثيق وتفعيل حساب (مطعم أو جمعية)
router.put('/verify/:userId', async (req, res) => {
    try {
        const [result] = await db.query(
            'UPDATE users SET is_verified = TRUE WHERE user_id = ?',
            [req.params.userId]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'المستخدم غير موجود' });
        }
        res.json({ message: 'تم توثيق وتفعيل الحساب بنجاح' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 4. رفض وحذف حساب غير موثق
router.delete('/reject/:userId', async (req, res) => {
    try {
        const [result] = await db.query(
            'DELETE FROM users WHERE user_id = ? AND is_verified = FALSE',
            [req.params.userId]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'الحساب غير موجود أو موثق مسبقاً' });
        }
        res.json({ message: 'تم رفض وحذف الحساب بنجاح' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 5. جلب قائمة جميع المستخدمين
router.get('/users', async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT user_id, full_name, email, phone, role, is_verified, compliance_points, created_at
             FROM users
             ORDER BY created_at DESC`
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;