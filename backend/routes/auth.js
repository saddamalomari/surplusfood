const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { authenticateToken } = require('../middleware/authMiddleware');

const router = express.Router();

// إنشاء حساب جديد
router.post('/register', async (req, res) => {
    const {
        full_name,
        email,
        password,
        phone,
        role,
        business_name,
        address,
        charity_name,
        license_number,
        license_doc_url
    } = req.body;

    if (!full_name || !email || !password || !phone) {
        return res.status(400).json({ error: 'جميع الحقول الأساسية مطلوبة' });
    }

    const allowedRoles = ['consumer', 'restaurant', 'charity'];
    const userRole = allowedRoles.includes(role) ? role : 'consumer';
    const isVerified = userRole === 'consumer' ? 1 : 0; // المستهلك يُفعّل فوراً، المطعم والجمعية ينتظران التوثيق

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const hashedPassword = await bcrypt.hash(password, 10);
        const [userResult] = await conn.query(
            'INSERT INTO users (full_name, email, password_hash, phone, role, is_verified) VALUES (?, ?, ?, ?, ?, ?)',
            [full_name, email, hashedPassword, phone, userRole, isVerified]
        );
        const userId = userResult.insertId;

if (userRole === 'restaurant') {
    await conn.query(
        'INSERT INTO restaurants (user_id, restaurant_name, business_name, address, phone) VALUES (?, ?, ?, ?, ?)',
        [
            userId,
            business_name || full_name,
            business_name || full_name,
            address || 'العقبة',
            phone
        ]
    );
        } else if (userRole === 'charity') {
            await conn.query(
                'INSERT INTO charities (user_id, charity_name, license_number, license_doc_url) VALUES (?, ?, ?, ?)',
                [
                    userId,
                    charity_name || full_name,
                    license_number || `LIC-${userId}`,
                    license_doc_url || null
                ]
            );
        }

        await conn.commit();
        res.status(201).json({
            message: isVerified
                ? 'تم إنشاء الحساب بنجاح! يمكنك تسجيل الدخول الآن.'
                : 'تم إنشاء الحساب بنجاح! بانتظار توثيق الإدارة لتفعيل حسابك.'
        });
    } catch (err) {
        await conn.rollback();
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ error: 'البريد الإلكتروني أو رقم الترخيص مسجل مسبقاً' });
        }
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// تسجيل الدخول
router.post('/login', async (req, res) => {
    const { email, password } = req.body;
    if (!email || !password) {
        return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور' });
    }

    try {
        const [rows] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
        if (rows.length === 0) {
            return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
        }

        const user = rows[0];
        const validPassword = await bcrypt.compare(password, user.password_hash);
        if (!validPassword) {
            return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
        }

        const verifiedFlag = user.is_verified ? 1 : 0;

        const token = jwt.sign(
            { user_id: user.user_id, role: user.role, full_name: user.full_name, is_verified: verifiedFlag },
            process.env.JWT_SECRET,
            { expiresIn: '24h' }
        );

        res.json({
            token,
            user: {
                user_id: user.user_id,
                full_name: user.full_name,
                role: user.role,
                is_verified: verifiedFlag
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// جلب بيانات المستخدم الحالي المحدّثة من قاعدة البيانات
router.get('/me', authenticateToken, async (req, res) => {
    try {
        const [rows] = await db.query(
            'SELECT user_id, full_name, email, phone, role, is_verified, compliance_points FROM users WHERE user_id = ? LIMIT 1',
            [req.user.user_id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ error: 'المستخدم غير موجود' });
        }
        const u = rows[0];
        res.json({
            user_id: u.user_id,
            full_name: u.full_name,
            email: u.email,
            phone: u.phone,
            role: u.role,
            is_verified: u.is_verified ? 1 : 0,
            compliance_points: u.compliance_points
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;