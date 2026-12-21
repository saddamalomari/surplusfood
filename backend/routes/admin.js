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
        console.error(err);
        res.status(500).json({ error: 'تعذر جلب الإحصاءات' });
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
        console.error(err);
        res.status(500).json({ error: 'تعذر جلب الطلبات' });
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
        console.error(err);
        res.status(500).json({ error: 'تعذر توثيق الحساب' });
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
        console.error(err);
        res.status(500).json({ error: 'تعذر رفض الحساب' });
    }
});

// 5. جلب قائمة جميع المستخدمين
router.get('/users', async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT user_id, full_name, email, phone, role, is_verified, is_active, created_at
             FROM users
             ORDER BY created_at DESC`
        );
        res.json(rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'تعذر جلب المستخدمين' });
    }
});

// 6. إيقاف أو تفعيل حساب
router.put('/users/:id/status', async (req, res) => {
    try {
        const suspended = Boolean(req.body.suspended);
        const [result] = await db.query(
            "UPDATE users SET is_active = ? WHERE user_id = ? AND role <> 'admin'",
            [suspended ? 0 : 1, req.params.id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'الحساب غير موجود أو لا يمكن تعديله' });
        }
        res.json({ message: suspended ? 'تم إيقاف الحساب' : 'تم تفعيل الحساب' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'تعذر تحديث الحساب' });
    }
});

// 7. حذف حساب
router.delete('/users/:id', async (req, res) => {
    try {
        const [result] = await db.query(
            "DELETE FROM users WHERE user_id = ? AND role <> 'admin'",
            [req.params.id]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'الحساب غير موجود أو لا يمكن حذفه' });
        }
        res.json({ message: 'تم حذف الحساب' });
    } catch (err) {
        console.error(err);
        if (err.code === 'ER_ROW_IS_REFERENCED_2') {
            return res.status(409).json({ error: 'للحساب سجلات مرتبطة، استخدم الإيقاف بدل الحذف' });
        }
        res.status(500).json({ error: 'تعذر حذف الحساب' });
    }
});

// 8. جلب جميع الوجبات (بأسماء الحقول التي تتوقعها الواجهة)
router.get('/meals', async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT m.*, r.business_name, r.user_id AS restaurant_id,
                    m.quantity_available AS quantity,
                    m.pickup_deadline AS expires_at,
                    CASE m.status WHEN 'active' THEN 'available' WHEN 'sold_out' THEN 'sold' ELSE m.status END AS status
             FROM meals m
             JOIN restaurants r ON m.restaurant_id = r.restaurant_id
             ORDER BY m.created_at DESC`
        );
        res.json(rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'تعذر جلب الوجبات' });
    }
});

// 9. إيقاف أو إعادة تفعيل عرض
router.put('/meals/:id/suspend', async (req, res) => {
    try {
        const suspended = Boolean(req.body.suspended);
        const sql = suspended
            ? "UPDATE meals SET status = 'suspended' WHERE meal_id = ? AND status <> 'deleted'"
            : `UPDATE meals SET status = CASE
                   WHEN pickup_deadline <= NOW() THEN 'expired'
                   WHEN quantity_available <= 0 THEN 'sold_out'
                   ELSE 'active' END
               WHERE meal_id = ? AND status = 'suspended'`;
        const [result] = await db.query(sql, [req.params.id]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'العرض غير موجود أو لا يمكن تعديله' });
        res.json({ message: suspended ? 'تم إيقاف العرض' : 'تم إلغاء إيقاف العرض' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'تعذر تحديث العرض' });
    }
});

// 10. حذف عرض مخالف (حذف ظاهري للحفاظ على سجل الحجوزات)
router.delete('/meals/:id', async (req, res) => {
    try {
        const [result] = await db.query("UPDATE meals SET status = 'deleted' WHERE meal_id = ?", [req.params.id]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'العرض غير موجود' });
        res.json({ message: 'تم حذف العرض' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'تعذر حذف العرض' });
    }
});

// 11. ملف المستخدم
router.get('/users/:id/details', async (req, res) => {
    try {
        const id = req.params.id;
        const [[user]] = await db.query(
            `SELECT user_id, full_name, email, phone, role, is_verified, is_active, created_at
             FROM users WHERE user_id = ?`, [id]);
        if (!user) return res.status(404).json({ error: 'المستخدم غير موجود' });

        let profile = {}, orders = [], reviews = [], reports = [];

        if (user.role === 'restaurant') {
            const [[r]] = await db.query('SELECT restaurant_id, business_name, address FROM restaurants WHERE user_id = ?', [id]);
            if (r) {
                profile = r;
                [orders] = await db.query(
                    `SELECT x.reservation_id AS order_id, x.status, x.reserved_at AS created_at, m.title AS meal_name,
                            u.full_name AS customer_name, m.discounted_price * x.quantity AS total_price
                     FROM reservations x
                     JOIN meals m ON x.meal_id = m.meal_id
                     JOIN users u ON x.consumer_id = u.user_id
                     WHERE m.restaurant_id = ? ORDER BY x.reserved_at DESC LIMIT 100`, [r.restaurant_id]);
                const [rows] = await db.query('SELECT * FROM ratings_reports WHERE restaurant_id = ?', [r.restaurant_id]);
                reviews = rows.filter(x => !x.is_report);
                reports = rows.filter(x => x.is_report);
            }
        } else if (user.role === 'consumer') {
            [orders] = await db.query(
                `SELECT x.reservation_id AS order_id, x.status, x.reserved_at AS created_at, m.title AS meal_name,
                        r.business_name AS restaurant_name, m.discounted_price * x.quantity AS total_price
                 FROM reservations x
                 JOIN meals m ON x.meal_id = m.meal_id
                 JOIN restaurants r ON m.restaurant_id = r.restaurant_id
                 WHERE x.consumer_id = ? ORDER BY x.reserved_at DESC LIMIT 100`, [id]);
        } else if (user.role === 'charity') {
            const [[c]] = await db.query('SELECT charity_id, charity_name, license_number FROM charities WHERE user_id = ?', [id]);
            if (c) {
                profile = c;
                [orders] = await db.query(
                    `SELECT d.donation_id AS order_id, d.status, m.title AS meal_name, r.business_name AS restaurant_name
                     FROM donations d
                     JOIN meals m ON d.meal_id = m.meal_id
                     JOIN restaurants r ON m.restaurant_id = r.restaurant_id
                     WHERE d.charity_id = ? ORDER BY d.donation_id DESC LIMIT 100`, [c.charity_id]);
            }
        }

        const stage = { reserved: 'created', claimed: 'created' };
        orders = orders.map(o => ({ ...o, status: stage[o.status] || o.status }));
        res.json({ user, profile, orders, reviews, reports, violations: [], actions: [] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'تعذر جلب ملف المستخدم' });
    }
});

// 12. تعديل بيانات مستخدم (الحقل الفارغ لا يمسح القيمة المحفوظة)
router.put('/users/:id', async (req, res) => {
    const b = req.body;
    const keep = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
    try {
        const [result] = await db.query(
            `UPDATE users SET full_name = COALESCE(?, full_name), email = COALESCE(?, email),
                    phone = COALESCE(?, phone), is_verified = COALESCE(?, is_verified)
             WHERE user_id = ?`,
            [keep(b.full_name), keep(b.email), keep(b.phone),
             typeof b.is_verified === 'boolean' ? b.is_verified : null, req.params.id]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'المستخدم غير موجود' });

        await db.query(
            'UPDATE restaurants SET business_name = COALESCE(?, business_name), address = COALESCE(?, address) WHERE user_id = ?',
            [keep(b.business_name), keep(b.address), req.params.id]);
        await db.query(
            'UPDATE charities SET charity_name = COALESCE(?, charity_name), license_number = COALESCE(?, license_number) WHERE user_id = ?',
            [keep(b.charity_name), keep(b.license_number), req.params.id]);
        res.json({ message: 'تم حفظ التعديلات' });
    } catch (err) {
        console.error(err);
        if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'البريد مستخدم لحساب آخر' });
        res.status(500).json({ error: 'تعذر حفظ التعديلات' });
    }
});

module.exports = router;