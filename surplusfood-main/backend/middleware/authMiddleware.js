const jwt = require('jsonwebtoken');
const db = require('../config/db'); // تأكد من تطابق مسار الاتصال بقاعدة البيانات

function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });

    jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
        if (err) return res.status(403).json({ error: 'جلسة غير صالحة أو منتهية' });
        req.user = user;
        next();
    });
}

function authorizeRoles(...roles) {
    return (req, res, next) => {
        if (!req.user || !roles.includes(req.user.role)) {
            return res.status(403).json({ error: 'غير مصرح لك بهذا الإجراء' });
        }
        next();
    };
}

// التحقق من أن الحساب جمعية خيرية وموثّقة من قِبل الأدمن قبل السماح بالحجز
async function requireVerifiedCharity(req, res, next) {
    try {
        if (!req.user) {
            return res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
        }

        if (req.user.role !== 'charity') {
            return res.status(403).json({ error: 'هذا الإجراء مخصص للجمعيات الخيرية فقط' });
        }

        // جلب أحدث حالة توثيق مباشرة من قاعدة البيانات لضمان التفعيل الفوري بعد اعتماد الأدمن
        const [rows] = await db.query(
            'SELECT verification_status FROM users WHERE id = ? LIMIT 1',
            [req.user.id]
        );

        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: 'حساب الجمعية غير موجود' });
        }

        const status = rows[0].verification_status;
        req.user.verification_status = status;

        if (status !== 'verified') {
            return res.status(403).json({
                error: 'حساب الجمعية قيد المراجعة والتوثيق من قِبل الإدارة، ولا يمكن حجز الطعام قبل توثيقه',
                verification_status: status
            });
        }

        next();
    } catch (err) {
        console.error('Error verifying charity status:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء التحقق من حالة توثيق الجمعية' });
    }
}

module.exports = { authenticateToken, authorizeRoles, requireVerifiedCharity };