const express = require('express');
const router = express.Router();
const db = require('../config/db');

const AI_SERVICE_URL = (
    process.env.AI_SERVICE_URL || 'https://surplusfood-qcr7.onrender.com'
).replace(/\/+$/, '');

const AI_SERVICE_TIMEOUT_MS = Number(process.env.AI_SERVICE_TIMEOUT_MS || 90000);

// 1. تسجيل مبيعات يومية وخصم المواد الخام تلقائياً حسب الوصفة (recipe)
router.post('/sales', async (req, res) => {
    const { provider_id, meal_key, sale_date, prepared_qty = 0, sold_qty } = req.body;

    if (!provider_id || !meal_key || !sale_date || sold_qty === undefined) {
        return res.status(400).json({
            error: 'يرجى إرسال provider_id و meal_key و sale_date و sold_qty'
        });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const parsedDate = new Date(sale_date);
        if (Number.isNaN(parsedDate.getTime())) {
            await conn.rollback();
            return res.status(400).json({ error: 'صيغة التاريخ غير صحيحة' });
        }

        const dayOfWeek = parsedDate.getDay();

        await conn.query(
            `INSERT INTO daily_sales_history
             (provider_id, meal_key, sale_date, day_of_week, prepared_qty, sold_qty)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [provider_id, meal_key, sale_date, dayOfWeek, Number(prepared_qty) || 0, Number(sold_qty)]
        );

        const [recipeItems] = await conn.query(
            `SELECT r.material_id, r.quantity_per_unit
             FROM recipes r
             INNER JOIN raw_materials m ON r.material_id = m.material_id
             WHERE r.meal_key = ? AND m.provider_id = ?`,
            [meal_key, provider_id]
        );

        for (const item of recipeItems) {
            const totalUsed = Number(sold_qty) * Number(item.quantity_per_unit);
            await conn.query(
                `UPDATE raw_materials
                 SET current_stock = GREATEST(0, current_stock - ?)
                 WHERE material_id = ? AND provider_id = ?`,
                [totalUsed, item.material_id, provider_id]
            );
        }

        await conn.commit();
        return res.status(201).json({
            message: 'تم تسجيل المبيعات وتحديث رصيد المواد الخام بنجاح'
        });
    } catch (err) {
        await conn.rollback();
        console.error('Error recording sales:', err);
        return res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// 2. تشغيل التنبؤ بالطلبات والمواد الخام لليوم التالي أو تاريخ محدد
router.post('/generate', async (req, res) => {
    const { provider_id, target_date, safety_factor = 0.1 } = req.body;

    if (!provider_id) {
        return res.status(400).json({ error: 'يرجى تحديد provider_id' });
    }

    try {
        const response = await fetch(`${AI_SERVICE_URL}/api/forecast/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                provider_id: Number(provider_id),
                target_date: target_date || null,
                safety_factor: Number(safety_factor)
            }),
            signal: AbortSignal.timeout(AI_SERVICE_TIMEOUT_MS)
        });

        const data = await response.json();
        if (!response.ok) {
            return res.status(response.status).json(data);
        }

        return res.json(data);
    } catch (err) {
        console.error('AI service connection error:', err);
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        return res.status(isTimeout ? 504 : 502).json({
            error: isTimeout
                ? 'انتهت مهلة انتظار خدمة التنبؤ (قد تكون في وضع الإقلاع على Render)'
                : 'تعذر الاتصال بخدمة التنبؤ (Python AI Service)',
            details: err.message
        });
    }
});

// 3. جلب قائمة الجمعيات الخيرية المتاحة
router.get('/charities', async (req, res) => {
    try {
        const [rows] = await db.query(
            'SELECT charity_id, user_id, charity_name FROM charities ORDER BY charity_id ASC'
        );
        return res.json({ charities: rows });
    } catch (err) {
        console.error('Error fetching charities:', err);
        return res.status(500).json({ error: err.message });
    }
});

// جلب التبرعات المخصصة لجمعية محددة
router.get('/charity-donations/:charityId', async (req, res) => {
    const { charityId } = req.params;
    try {
        const [rows] = await db.query(
            `SELECT d.donation_id, d.meal_id, d.charity_id, d.quantity, d.created_at,
                    c.charity_name,
                    m.title, m.description, m.storage_method, m.allergens, m.pickup_deadline, m.status,
                    m.restaurant_id
             FROM donations d
             LEFT JOIN charities c ON d.charity_id = c.charity_id
             INNER JOIN meals m ON d.meal_id = m.meal_id
             WHERE d.charity_id = ?
             ORDER BY d.donation_id DESC`,
            [Number(charityId)]
        );
        return res.json({ donations: rows });
    } catch (err) {
        return res.json({ donations: [], note: err.message });
    }
});

// 4. تحويل الفائض المتوقع إلى وجبة (تبرع مجاني عام / تخفيض بالسعر / مخصص لجمعية)
router.post('/convert-surplus-to-meal', async (req, res) => {
    const {
        provider_id,
        restaurant_id,
        title,
        description,
        quantity_available,
        pickup_deadline,
        storage_method,
        allergens,
        mode = 'donation', // 'donation' | 'discounted' | 'charity'
        offer_type,
        charity_id = null,
        is_charity_exclusive = false,
        original_price = 0.0,
        discounted_price = 0.0
    } = req.body;

    const requestedId = Number(restaurant_id || provider_id);
    const qtyToAdd = Number(quantity_available);
    const effectiveMode = mode || offer_type || 'donation';

    if (!requestedId || !title || !Number.isFinite(qtyToAdd) || qtyToAdd <= 0) {
        return res.status(400).json({
            error: 'يرجى تحديد restaurant_id (أو provider_id) و title و quantity_available موجبة'
        });
    }

    const isDiscounted = effectiveMode === 'discounted';
    const parsedCharityId = charity_id !== null && charity_id !== '' ? Number(charity_id) : null;
    const isCharityExclusive =
        effectiveMode === 'charity' &&
        Boolean(is_charity_exclusive || parsedCharityId) &&
        Number.isInteger(parsedCharityId) &&
        parsedCharityId > 0;

    if (effectiveMode === 'charity' && !isCharityExclusive) {
        return res.status(400).json({
            error: 'يرجى اختيار جمعية صالحة عند تحويل الفائض إلى تبرع مخصص لجمعية'
        });
    }

    const dbOfferType = isDiscounted ? 'discounted' : 'donation';
    const finalOriginalPrice = isDiscounted ? Number(original_price) || 0.0 : 0.0;
    const finalDiscountedPrice = isDiscounted ? Number(discounted_price) || 0.0 : 0.0;

    if (isDiscounted && (finalOriginalPrice <= 0 || finalDiscountedPrice <= 0)) {
        return res.status(400).json({
            error: 'يرجى إدخال السعر الأصلي والسعر بعد التخفيض بشكل صحيح'
        });
    }

    const defaultDeadlineDate = new Date(Date.now() + 6 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const formattedDeadline =
        pickup_deadline ||
        `${defaultDeadlineDate.getFullYear()}-${pad(defaultDeadlineDate.getMonth() + 1)}-${pad(defaultDeadlineDate.getDate())} ${pad(defaultDeadlineDate.getHours())}:${pad(defaultDeadlineDate.getMinutes())}:${pad(defaultDeadlineDate.getSeconds())}`;

    const finalDescription =
        description ||
        (isCharityExclusive
            ? `فائض طعام مخصص للتبرع لصالح الجمعية رقم #${parsedCharityId}`
            : isDiscounted
            ? 'فائض طعام معروض بسعر مخفّض لتقليل الهدر الغذائي'
            : 'فائض طعام صالح للاستهلاك تم تحويله للتبرع المجاني العام');

    try {
        const [restRows] = await db.query(
            `SELECT restaurant_id
             FROM restaurants
             WHERE restaurant_id = ? OR user_id = ?
             ORDER BY CASE WHEN restaurant_id = ? THEN 0 ELSE 1 END
             LIMIT 1`,
            [requestedId, requestedId, requestedId]
        );

        if (restRows.length === 0) {
            return res.status(404).json({
                error: 'لم يتم العثور على مطعم مرتبط بهذا المعرّف في جدول restaurants'
            });
        }

        const restId = Number(restRows[0].restaurant_id);

        // لا ندمج إلا مع وجبة تطابق نفس حالة التخصيص لجمعية لتفادي تلويث تبرع عام بـ charity_id
        const [existingMeals] = await db.query(
            `SELECT m.meal_id, m.quantity_available
             FROM meals m
             LEFT JOIN donations d ON d.meal_id = m.meal_id
             WHERE m.restaurant_id = ?
               AND m.title = ?
               AND m.offer_type = ?
               AND m.discounted_price = ?
               AND m.status = 'active'
               AND m.pickup_deadline > NOW()
               AND (
                   (? = 1 AND d.charity_id = ?)
                   OR (? = 0 AND d.charity_id IS NULL)
               )
             ORDER BY m.meal_id DESC
             LIMIT 1`,
            [
                restId,
                title,
                dbOfferType,
                finalDiscountedPrice,
                isCharityExclusive ? 1 : 0,
                parsedCharityId,
                isCharityExclusive ? 0 : 1
            ]
        );

        let targetMealId;
        let merged = false;
        let finalQty = qtyToAdd;

        if (existingMeals.length > 0) {
            const existing = existingMeals[0];
            finalQty = Number(existing.quantity_available) + qtyToAdd;
            targetMealId = existing.meal_id;
            merged = true;

            await db.query(
                `UPDATE meals
                 SET quantity_available = ?,
                     pickup_deadline = ?,
                     description = ?
                 WHERE meal_id = ?`,
                [finalQty, formattedDeadline, finalDescription, targetMealId]
            );

            if (isCharityExclusive) {
                await db.query(
                    `UPDATE donations
                     SET quantity = quantity + ?
                     WHERE meal_id = ? AND charity_id = ?`,
                    [qtyToAdd, targetMealId, parsedCharityId]
                );
            }
        } else {
            const [result] = await db.query(
                `INSERT INTO meals
                 (restaurant_id, title, description, quantity_available, original_price, discounted_price, offer_type, prepared_at, storage_method, allergens, pickup_deadline, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, 'active')`,
                [
                    restId,
                    title,
                    finalDescription,
                    qtyToAdd,
                    finalOriginalPrice,
                    finalDiscountedPrice,
                    dbOfferType,
                    storage_method || 'حرارة الغرفة (مخبوزات)',
                    allergens || 'لا يوجد',
                    formattedDeadline
                ]
            );
            targetMealId = result.insertId;

            if (isCharityExclusive) {
                await db.query(
                    `INSERT INTO donations (meal_id, charity_id, quantity)
                     VALUES (?, ?, ?)`,
                    [targetMealId, parsedCharityId, qtyToAdd]
                );
            }
        }

        return res.status(merged ? 200 : 201).json({
            message: merged
                ? 'تم دمج الفائض وتحديث الكمية المتاحة بنجاح'
                : 'تم تحويل الفائض بنجاح',
            meal_id: targetMealId,
            restaurant_id: restId,
            quantity_available: finalQty,
            mode: isCharityExclusive ? 'charity' : effectiveMode,
            charity_id: isCharityExclusive ? parsedCharityId : null,
            is_charity_exclusive: isCharityExclusive ? 1 : 0,
            merged
        });
    } catch (err) {
        console.error('Error converting surplus to meal:', err);
        return res.status(500).json({ error: err.message });
    }
});

// جلب المواد الخام الخاصة بمزود معين
router.get('/materials/:providerId', async (req, res) => {
    const { providerId } = req.params;
    try {
        const [rows] = await db.query(
            `SELECT material_id, provider_id, name, name AS material_name, unit, current_stock, min_stock, expiry_date, updated_at
             FROM raw_materials
             WHERE provider_id = ?
             ORDER BY material_id ASC`,
            [Number(providerId)]
        );
        return res.json({ materials: rows });
    } catch (err) {
        console.error('Error fetching materials:', err);
        return res.status(500).json({ error: err.message });
    }
});

// إضافة مادة خام جديدة أو تزويد رصيد مادة موجودة
router.post('/materials', async (req, res) => {
    const { provider_id, material_name, name, unit = 'kg', current_stock = 0, min_stock = 0 } = req.body;
    const matName = (material_name || name || '').trim();

    if (!provider_id || !matName) {
        return res.status(400).json({ error: 'يرجى تحديد provider_id و اسم المادة الخام' });
    }

    try {
        const [existing] = await db.query(
            `SELECT material_id, current_stock
             FROM raw_materials
             WHERE provider_id = ? AND name = ?
             LIMIT 1`,
            [Number(provider_id), matName]
        );

        if (existing.length > 0) {
            const newStock = Number(existing[0].current_stock) + Number(current_stock || 0);
            await db.query(
                `UPDATE raw_materials
                 SET current_stock = ?, unit = ?, updated_at = NOW()
                 WHERE material_id = ?`,
                [newStock, unit, existing[0].material_id]
            );
            return res.json({
                message: 'تم تحديث رصيد المادة الخام بنجاح',
                material_id: existing[0].material_id,
                current_stock: newStock
            });
        }

        const [result] = await db.query(
            `INSERT INTO raw_materials (provider_id, name, unit, current_stock, min_stock, updated_at)
             VALUES (?, ?, ?, ?, ?, NOW())`,
            [Number(provider_id), matName, unit, Number(current_stock || 0), Number(min_stock || 0)]
        );

        return res.status(201).json({
            message: 'تمت إضافة المادة الخام بنجاح',
            material_id: result.insertId
        });
    } catch (err) {
        console.error('Error saving material:', err);
        return res.status(500).json({ error: err.message });
    }
});

// جلب الوصفات المرتبطة بمواد المزود
router.get('/recipes/:providerId', async (req, res) => {
    const { providerId } = req.params;
    try {
        const [rows] = await db.query(
            `SELECT r.recipe_id, r.meal_key, r.material_id, r.quantity_per_unit,
                    m.name AS material_name, m.unit
             FROM recipes r
             INNER JOIN raw_materials m ON r.material_id = m.material_id
             WHERE m.provider_id = ?
             ORDER BY r.meal_key ASC, r.recipe_id ASC`,
            [Number(providerId)]
        );
        return res.json({ recipes: rows });
    } catch (err) {
        console.error('Error fetching recipes:', err);
        return res.status(500).json({ error: err.message });
    }
});

// إضافة أو تحديث مكون في وصفة وجبة
router.post('/recipes', async (req, res) => {
    const { provider_id, meal_key, material_id, quantity_per_unit } = req.body;

    if (!provider_id || !meal_key || !material_id || !quantity_per_unit || Number(quantity_per_unit) <= 0) {
        return res.status(400).json({
            error: 'يرجى تحديد المزود واسم الوجبة والمادة الخام والكمية المستهلكة للوجبة الواحدة'
        });
    }

    try {
        const normalizedMeal = meal_key.trim().toLowerCase();
        const matId = Number(material_id);
        const provId = Number(provider_id);

        // التحقق من أن المادة الخام تابعة للمزوّد المطلوب
        const [materialRows] = await db.query(
            'SELECT material_id FROM raw_materials WHERE material_id = ? AND provider_id = ? LIMIT 1',
            [matId, provId]
        );

        if (materialRows.length === 0) {
            return res.status(404).json({
                error: 'المادة الخام غير موجودة أو لا تتبع هذا المزود'
            });
        }

        // البحث عن وصفة موجودة لنفس المزود والوجبة والمادة الخام
        const [existing] = await db.query(
            `SELECT r.recipe_id
             FROM recipes r
             INNER JOIN raw_materials m ON r.material_id = m.material_id
             WHERE r.meal_key = ? AND r.material_id = ? AND m.provider_id = ?
             LIMIT 1`,
            [normalizedMeal, matId, provId]
        );

        if (existing.length > 0) {
            await db.query(
                'UPDATE recipes SET quantity_per_unit = ? WHERE recipe_id = ?',
                [Number(quantity_per_unit), existing[0].recipe_id]
            );
            return res.json({
                message: 'تم تحديث كمية المكون في الوصفة بنجاح',
                recipe_id: existing[0].recipe_id
            });
        }

        const [result] = await db.query(
            'INSERT INTO recipes (meal_key, material_id, quantity_per_unit) VALUES (?, ?, ?)',
            [normalizedMeal, matId, Number(quantity_per_unit)]
        );

        return res.status(201).json({
            message: 'تم ربط المكون بوصفة الوجبة بنجاح',
            recipe_id: result.insertId
        });
    } catch (err) {
        console.error('Error saving recipe:', err);
        return res.status(500).json({ error: err.message });
    }
});

// 5. عرض التوقعات المحفوظة من قاعدة البيانات لتاريخ معين
router.get('/:providerId', async (req, res) => {
    const { providerId } = req.params;
    const { targetDate } = req.query;

    try {
        let query = `
            SELECT forecast_id, provider_id, target_date, meal_key,
                   predicted_orders, recommended_purchase_qty, expected_surplus_qty, created_at
            FROM daily_forecasts
            WHERE provider_id = ?
        `;
        const params = [providerId];

        if (targetDate) {
            query += ' AND target_date = ?';
            params.push(targetDate);
        }

        query += ' ORDER BY target_date DESC, forecast_id DESC';

        const [rows] = await db.query(query, params);
        return res.json({ forecasts: rows });
    } catch (err) {
        console.error('Error fetching forecasts:', err);
        return res.status(500).json({ error: err.message });
    }
});

module.exports = router;