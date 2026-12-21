const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { authenticateToken } = require('../middleware/authMiddleware');

const AI_SERVICE_URL = (process.env.AI_SERVICE_URL || '')
    .trim()
    .replace(/\/+$/, '');

const MAX_QUANTITY = 1000000;

// --------------------------------------------------
// Access control
// --------------------------------------------------

// A restaurant may only touch its own data (provider_id = its user_id).
// Admins may access any provider.
function ownProviderOnly(req, res, next) {
    const { user_id, role, is_verified } = req.user || {};

    if (role === 'admin') return next();

    if (role !== 'restaurant' || !is_verified || !user_id) {
        return res.status(403).json({ error: 'هذه العملية متاحة للمطاعم الموثّقة فقط.' });
    }

    const requested = [
        req.params.providerId,
        req.query.provider_id,
        req.body?.provider_id,
        req.body?.restaurant_id
    ];

    if (requested.some((id) => id !== undefined && id !== null && Number(id) !== Number(user_id))) {
        return res.status(403).json({ error: 'لا يمكنك الوصول إلى بيانات مزود آخر.' });
    }

    if (req.method === 'POST' || req.method === 'PUT') {
        req.body = { ...req.body, provider_id: Number(user_id) };
    }

    return next();
}

const providerOnly = [authenticateToken, ownProviderOnly];

// --------------------------------------------------
// Shared validation helpers
// --------------------------------------------------

function isPositiveInteger(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0;
}

function isNonNegativeNumber(value) {
    if (value === null || value === undefined || value === '') {
        return false;
    }

    const number = Number(value);
    return Number.isFinite(number) && number >= 0;
}

function isPositiveNumber(value) {
    if (value === null || value === undefined || value === '') {
        return false;
    }

    const number = Number(value);
    return Number.isFinite(number) && number > 0;
}

function parseBoolean(value) {
    if (value === true || value === 1 || value === '1') {
        return true;
    }

    if (
        value === false ||
        value === 0 ||
        value === '0' ||
        value === null ||
        value === undefined ||
        value === ''
    ) {
        return false;
    }

    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();

        if (normalized === 'true') return true;
        if (normalized === 'false') return false;
    }

    return null;
}

function isValidDate(value) {
    if (typeof value !== 'string' || !value.trim()) {
        return false;
    }

    const date = new Date(value);
    return !Number.isNaN(date.getTime());
}

function isValidSqlDate(value) {
    if (typeof value !== 'string') {
        return false;
    }

    // Accept YYYY-MM-DD or a valid SQL datetime string.
    const normalized = value.trim();

    if (!/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(normalized)) {
        return false;
    }

    const datePart = normalized.slice(0, 10);
    const [year, month, day] = datePart.split('-').map(Number);

    const date = new Date(Date.UTC(year, month - 1, day));

    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
}

function sendServerError(res, label, error) {
    console.error(`${label}:`, error);

    return res.status(500).json({
        error: 'حدث خطأ داخلي أثناء تنفيذ العملية. يرجى المحاولة لاحقاً.'
    });
}

// --------------------------------------------------
// 1. Record daily sales and deduct recipe materials
// --------------------------------------------------

router.post('/sales', providerOnly, async (req, res) => {
    const {
        provider_id,
        meal_key,
        sale_date,
        prepared_qty = 0,
        sold_qty
    } = req.body || {};

    const providerId = Number(provider_id);
    const preparedQty = Number(prepared_qty);
    const soldQty = Number(sold_qty);

    if (
        !isPositiveInteger(providerId) ||
        typeof meal_key !== 'string' ||
        !meal_key.trim() ||
        !isValidSqlDate(sale_date) ||
        sold_qty === undefined ||
        !Number.isSafeInteger(soldQty) ||
        soldQty < 0 ||
        soldQty > MAX_QUANTITY ||
        !Number.isSafeInteger(preparedQty) ||
        preparedQty < 0 ||
        preparedQty > MAX_QUANTITY
    ) {
        return res.status(400).json({
            error: 'يرجى إدخال مزود ووجبة وتاريخ وكميات صحيحة.'
        });
    }

    if (soldQty > preparedQty && preparedQty > 0) {
        return res.status(400).json({
            error: 'الكمية المباعة لا يمكن أن تتجاوز الكمية المحضّرة.'
        });
    }

    let conn;

    try {
        conn = await db.getConnection();
        await conn.beginTransaction();

        const normalizedMealKey = meal_key.trim().toLowerCase();

        const [recipeItems] = await conn.query(
            `SELECT
                r.material_id,
                r.quantity_per_unit,
                m.current_stock,
                m.name
             FROM recipes r
             INNER JOIN raw_materials m
                ON m.material_id = r.material_id
             WHERE r.meal_key = ?
               AND m.provider_id = ?
             FOR UPDATE`,
            [normalizedMealKey, providerId]
        );

        // Verify every material has enough stock before deducting anything.
        for (const item of recipeItems) {
            const quantityPerUnit = Number(item.quantity_per_unit);
            const currentStock = Number(item.current_stock);

            if (
                !Number.isFinite(quantityPerUnit) ||
                quantityPerUnit < 0 ||
                !Number.isFinite(currentStock) ||
                currentStock < 0
            ) {
                await conn.rollback();

                return res.status(400).json({
                    error: 'توجد بيانات غير صحيحة في وصفة الوجبة أو مخزون المواد.'
                });
            }

            const totalUsed = soldQty * quantityPerUnit;

            if (totalUsed > currentStock) {
                await conn.rollback();

                return res.status(409).json({
                    error: `المخزون غير كافٍ للمادة: ${item.name}`,
                    material_id: item.material_id,
                    available_stock: currentStock,
                    required_stock: totalUsed
                });
            }
        }

        await conn.query(
            `INSERT INTO daily_sales_history
                (provider_id, meal_key, sale_date, day_of_week, prepared_qty, sold_qty)
             VALUES (?, ?, ?, DAYOFWEEK(?), ?, ?)`,
            [
                providerId,
                normalizedMealKey,
                sale_date,
                sale_date,
                preparedQty,
                soldQty
            ]
        );

        for (const item of recipeItems) {
            const totalUsed =
                soldQty * Number(item.quantity_per_unit);

            if (totalUsed === 0) {
                continue;
            }

            const [updateResult] = await conn.query(
                `UPDATE raw_materials
                 SET current_stock = current_stock - ?,
                     updated_at = NOW()
                 WHERE material_id = ?
                   AND provider_id = ?
                   AND current_stock >= ?`,
                [
                    totalUsed,
                    item.material_id,
                    providerId,
                    totalUsed
                ]
            );

            if (updateResult.affectedRows !== 1) {
                throw new Error(
                    `Stock update conflict for material ${item.material_id}`
                );
            }
        }

        await conn.commit();

        return res.status(201).json({
            message: 'تم تسجيل المبيعات وتحديث رصيد المواد الخام بنجاح.',
            materials_deducted: recipeItems.length
        });
    } catch (error) {
        if (conn) {
            try {
                await conn.rollback();
            } catch (rollbackError) {
                console.error('Sales rollback failed:', rollbackError);
            }
        }

        return sendServerError(res, 'Error recording sales', error);
    } finally {
        if (conn) {
            conn.release();
        }
    }
});

// --------------------------------------------------
// 2. Generate AI forecast
// --------------------------------------------------

router.post('/generate', providerOnly, async (req, res) => {
    const {
        provider_id,
        target_date = null,
        safety_factor = 0.1
    } = req.body || {};

    const providerId = Number(provider_id);
    const safetyFactor = Number(safety_factor);

    if (!isPositiveInteger(providerId)) {
        return res.status(400).json({
            error: 'يرجى تحديد معرّف مزود صالح.'
        });
    }

    if (
        !Number.isFinite(safetyFactor) ||
        safetyFactor < 0 ||
        safetyFactor > 1
    ) {
        return res.status(400).json({
            error: 'قيمة safety_factor يجب أن تكون بين 0 و 1.'
        });
    }

    if (target_date !== null && !isValidSqlDate(target_date)) {
        return res.status(400).json({
            error: 'تاريخ التنبؤ غير صالح. استخدم YYYY-MM-DD.'
        });
    }

    if (!AI_SERVICE_URL) {
        console.error('AI_SERVICE_URL is not configured.');

        return res.status(503).json({
            error: 'خدمة التنبؤ غير مهيأة حالياً. يرجى ضبط AI_SERVICE_URL في إعدادات الخادم.'
        });
    }

    let response;

    try {
        response = await fetch(
            `${AI_SERVICE_URL}/api/forecast/generate`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json'
                },
                body: JSON.stringify({
                    provider_id: providerId,
                    target_date,
                    safety_factor: safetyFactor
                }),
                // الخدمة المجانية قد تحتاج قرابة دقيقة لتستيقظ
                signal: AbortSignal.timeout(60000)
            }
        );
    } catch (error) {
        console.error('AI service connection error:', error);

        return res.status(502).json({
            error: 'تعذر الاتصال بخدمة التنبؤ بالذكاء الاصطناعي.'
        });
    }

    let data;

    try {
        const contentType = response.headers.get('content-type') || '';

        if (contentType.includes('application/json')) {
            data = await response.json();
        } else {
            const text = await response.text();
            data = { message: text };
        }
    } catch (error) {
        console.error('Invalid AI service response:', error);

        return res.status(502).json({
            error: 'استجابة خدمة التنبؤ غير صالحة.'
        });
    }

    if (!response.ok) {
        console.error(
            'AI service returned an error:',
            response.status,
            data
        );

        return res.status(502).json({
            error: 'فشلت خدمة التنبؤ في معالجة الطلب.',
            service_status: response.status
        });
    }

    return res.status(200).json(data);
});

// --------------------------------------------------
// 3. Get available charities
// --------------------------------------------------

router.get('/charities', async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT charity_id, user_id, charity_name
             FROM charities
             ORDER BY charity_id ASC`
        );

        return res.status(200).json({
            charities: rows
        });
    } catch (error) {
        return sendServerError(
            res,
            'Error fetching charities',
            error
        );
    }
});

// --------------------------------------------------
// 4. Get donations assigned to a charity
// --------------------------------------------------

router.get('/charity-donations/:charityId', async (req, res) => {
    const charityId = Number(req.params.charityId);

    if (!isPositiveInteger(charityId)) {
        return res.status(400).json({
            error: 'معرّف الجمعية غير صالح.'
        });
    }

    try {
        const [rows] = await db.query(
            `SELECT
                d.donation_id,
                d.meal_id,
                d.charity_id,
                d.quantity,
                d.created_at,
                c.charity_name,
                m.title,
                m.description,
                m.storage_method,
                m.allergens,
                m.pickup_deadline,
                m.status,
                m.restaurant_id
             FROM donations d
             LEFT JOIN charities c
                ON d.charity_id = c.charity_id
             INNER JOIN meals m
                ON d.meal_id = m.meal_id
             WHERE d.charity_id = ?
             ORDER BY d.donation_id DESC`,
            [charityId]
        );

        return res.status(200).json({
            donations: rows
        });
    } catch (error) {
        return sendServerError(
            res,
            'Error fetching charity donations',
            error
        );
    }
});

// --------------------------------------------------
// 5. Convert surplus into a meal
// --------------------------------------------------

router.post('/convert-surplus-to-meal', providerOnly, async (req, res) => {
    const body = req.body || {};

    const {
        provider_id,
        restaurant_id,
        title,
        description,
        quantity_available,
        pickup_deadline,
        storage_method,
        allergens,
        charity_id = null,
        is_charity_exclusive = false,
        original_price = 0,
        discounted_price = 0
    } = body;

    // Use nullish coalescing so the default mode does not override offer_type.
    const effectiveMode =
        body.mode ?? body.offer_type ?? 'donation';

    const requestedId = Number(restaurant_id ?? provider_id);
    const quantityToAdd = Number(quantity_available);

    if (
        !isPositiveInteger(requestedId) ||
        typeof title !== 'string' ||
        !title.trim() ||
        !Number.isSafeInteger(quantityToAdd) ||
        quantityToAdd <= 0 ||
        quantityToAdd > MAX_QUANTITY
    ) {
        return res.status(400).json({
            error: 'يرجى إدخال معرّف المطعم واسم الوجبة وكمية صحيحة.'
        });
    }

    if (!['donation', 'discounted', 'charity'].includes(effectiveMode)) {
        return res.status(400).json({
            error: 'نوع العرض غير صالح.'
        });
    }

    const isDiscounted = effectiveMode === 'discounted';

    const originalPrice = Number(original_price);
    const discountedPrice = Number(discounted_price);

    if (
        isDiscounted &&
        (
            !Number.isFinite(originalPrice) ||
            !Number.isFinite(discountedPrice) ||
            originalPrice <= 0 ||
            discountedPrice <= 0 ||
            discountedPrice >= originalPrice
        )
    ) {
        return res.status(400).json({
            error: 'يجب أن يكون السعران صحيحين، وأن يكون السعر المخفض أقل من السعر الأصلي.'
        });
    }

    const parsedCharityId =
        charity_id !== null && charity_id !== ''
            ? Number(charity_id)
            : null;

    const charityExclusiveFlag = parseBoolean(is_charity_exclusive);

    if (charityExclusiveFlag === null) {
        return res.status(400).json({
            error: 'قيمة تحديد التبرع الحصري للجمعية غير صالحة.'
        });
    }

    const isCharityExclusive =
        effectiveMode === 'charity' &&
        charityExclusiveFlag &&
        isPositiveInteger(parsedCharityId);

    if (
        effectiveMode === 'charity' &&
        !isCharityExclusive
    ) {
        return res.status(400).json({
            error: 'يرجى اختيار جمعية صالحة للتبرع المخصص.'
        });
    }

    if (
        effectiveMode === 'charity' &&
        charity_id !== null &&
        charity_id !== '' &&
        !isPositiveInteger(parsedCharityId)
    ) {
        return res.status(400).json({
            error: 'معرّف الجمعية غير صالح.'
        });
    }

    if (pickup_deadline && !isValidDate(pickup_deadline)) {
        return res.status(400).json({
            error: 'موعد الاستلام غير صالح.'
        });
    }

    const dbOfferType = isDiscounted
        ? 'discounted'
        : 'donation';

    const finalOriginalPrice = isDiscounted
        ? originalPrice
        : 0;

    const finalDiscountedPrice = isDiscounted
        ? discountedPrice
        : 0;

    const deadlineDate = pickup_deadline
        ? new Date(pickup_deadline)
        : new Date(Date.now() + 6 * 60 * 60 * 1000);

    if (deadlineDate.getTime() <= Date.now()) {
        return res.status(400).json({
            error: 'موعد الاستلام يجب أن يكون في المستقبل.'
        });
    }

    const formattedDeadline = deadlineDate
        .toISOString()
        .slice(0, 19)
        .replace('T', ' ');

    const finalTitle = title.trim();

    const finalDescription =
        typeof description === 'string' && description.trim()
            ? description.trim()
            : isCharityExclusive
                ? `فائض طعام مخصص للتبرع لصالح الجمعية رقم #${parsedCharityId}`
                : isDiscounted
                    ? 'فائض طعام معروض بسعر مخفّض لتقليل الهدر الغذائي'
                    : 'فائض طعام صالح للاستهلاك تم تحويله للتبرع المجاني العام';

    const finalStorageMethod =
        typeof storage_method === 'string' && storage_method.trim()
            ? storage_method.trim()
            : 'حرارة الغرفة (مخبوزات)';

    const finalAllergens =
        typeof allergens === 'string' && allergens.trim()
            ? allergens.trim()
            : 'لا يوجد';

    let conn;

    try {
        conn = await db.getConnection();
        await conn.beginTransaction();

        // Resolve restaurant by restaurant_id or user_id.
        // A restaurant is matched by user_id only, so its id can never
        // collide with another restaurant's restaurant_id.
        const [restaurantRows] = req.user.role !== 'admin'
            ? await conn.query(
                'SELECT restaurant_id FROM restaurants WHERE user_id = ? LIMIT 1 FOR UPDATE',
                [req.user.user_id]
            )
            : await conn.query(
            `SELECT restaurant_id
             FROM restaurants
             WHERE restaurant_id = ?
                OR user_id = ?
             ORDER BY
                CASE WHEN restaurant_id = ? THEN 0 ELSE 1 END
             LIMIT 1
             FOR UPDATE`,
            [
                requestedId,
                requestedId,
                requestedId
            ]
        );

        if (restaurantRows.length === 0) {
            await conn.rollback();

            return res.status(404).json({
                error: 'لم يتم العثور على مطعم مرتبط بهذا المعرّف.'
            });
        }

        const restaurantId = Number(
            restaurantRows[0].restaurant_id
        );

        // Confirm charity exists before creating a charity donation.
        if (isCharityExclusive) {
            const [charityRows] = await conn.query(
                `SELECT charity_id
                 FROM charities
                 WHERE charity_id = ?
                 LIMIT 1`,
                [parsedCharityId]
            );

            if (charityRows.length === 0) {
                await conn.rollback();

                return res.status(404).json({
                    error: 'الجمعية المحددة غير موجودة.'
                });
            }
        }

        // Find a compatible active meal to merge with.
        // Storage method and allergens are included to avoid merging
        // meals with different food safety information.
        const [existingMeals] = await conn.query(
            `SELECT
                m.meal_id,
                m.quantity_available
             FROM meals m
             LEFT JOIN donations d
                ON d.meal_id = m.meal_id
             WHERE m.restaurant_id = ?
               AND m.title = ?
               AND m.offer_type = ?
               AND m.original_price = ?
               AND m.discounted_price = ?
               AND m.storage_method = ?
               AND m.allergens = ?
               AND m.status = 'active'
               AND m.pickup_deadline > NOW()
               AND (
                    (? = 1 AND d.charity_id = ?)
                    OR
                    (? = 0 AND d.charity_id IS NULL)
               )
             ORDER BY m.meal_id DESC
             LIMIT 1
             FOR UPDATE`,
            [
                restaurantId,
                finalTitle,
                dbOfferType,
                finalOriginalPrice,
                finalDiscountedPrice,
                finalStorageMethod,
                finalAllergens,
                isCharityExclusive ? 1 : 0,
                parsedCharityId,
                isCharityExclusive ? 0 : 1
            ]
        );

        let targetMealId;
        let merged = false;
        let finalQuantity = quantityToAdd;

        if (existingMeals.length > 0) {
            const existingMeal = existingMeals[0];

            const existingQuantity =
                Number(existingMeal.quantity_available);

            if (
                !Number.isSafeInteger(existingQuantity) ||
                existingQuantity < 0 ||
                existingQuantity + quantityToAdd > MAX_QUANTITY
            ) {
                throw new Error('Invalid resulting meal quantity.');
            }

            finalQuantity = existingQuantity + quantityToAdd;
            targetMealId = existingMeal.meal_id;
            merged = true;

            await conn.query(
                `UPDATE meals
                 SET quantity_available = ?,
                     pickup_deadline = ?,
                     description = ?
                 WHERE meal_id = ?`,
                [
                    finalQuantity,
                    formattedDeadline,
                    finalDescription,
                    targetMealId
                ]
            );

            if (isCharityExclusive) {
                const [donationUpdate] = await conn.query(
                    `UPDATE donations
                     SET quantity = quantity + ?
                     WHERE meal_id = ?
                       AND charity_id = ?`,
                    [
                        quantityToAdd,
                        targetMealId,
                        parsedCharityId
                    ]
                );

                if (donationUpdate.affectedRows === 0) {
                    throw new Error(
                        'The matching charity donation record was not found.'
                    );
                }
            }
        } else {
            const [insertResult] = await conn.query(
                `INSERT INTO meals
                    (
                        restaurant_id,
                        title,
                        description,
                        quantity_available,
                        original_price,
                        discounted_price,
                        offer_type,
                        prepared_at,
                        storage_method,
                        allergens,
                        pickup_deadline,
                        status
                    )
                 VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, 'active')`,
                [
                    restaurantId,
                    finalTitle,
                    finalDescription,
                    quantityToAdd,
                    finalOriginalPrice,
                    finalDiscountedPrice,
                    dbOfferType,
                    finalStorageMethod,
                    finalAllergens,
                    formattedDeadline
                ]
            );

            targetMealId = insertResult.insertId;

            if (isCharityExclusive) {
                await conn.query(
                    `INSERT INTO donations
                        (meal_id, charity_id, quantity)
                     VALUES (?, ?, ?)`,
                    [
                        targetMealId,
                        parsedCharityId,
                        quantityToAdd
                    ]
                );
            }
        }

        await conn.commit();

        return res.status(merged ? 200 : 201).json({
            message: merged
                ? 'تم دمج الفائض وتحديث الكمية المتاحة بنجاح.'
                : 'تم تحويل الفائض بنجاح.',
            meal_id: targetMealId,
            restaurant_id: restaurantId,
            quantity_available: finalQuantity,
            mode: isCharityExclusive
                ? 'charity'
                : effectiveMode,
            charity_id: isCharityExclusive
                ? parsedCharityId
                : null,
            is_charity_exclusive: isCharityExclusive ? 1 : 0,
            merged
        });
    } catch (error) {
        if (conn) {
            try {
                await conn.rollback();
            } catch (rollbackError) {
                console.error(
                    'Surplus conversion rollback failed:',
                    rollbackError
                );
            }
        }

        return sendServerError(
            res,
            'Error converting surplus to meal',
            error
        );
    } finally {
        if (conn) {
            conn.release();
        }
    }
});

// --------------------------------------------------
// 6. Get raw materials for a provider
// --------------------------------------------------

router.get('/materials/:providerId', providerOnly, async (req, res) => {
    const providerId = Number(req.params.providerId);

    if (!isPositiveInteger(providerId)) {
        return res.status(400).json({
            error: 'معرّف المزود غير صالح.'
        });
    }

    try {
        const [rows] = await db.query(
            `SELECT
                material_id,
                provider_id,
                name,
                name AS material_name,
                unit,
                current_stock,
                min_stock,
                expiry_date,
                updated_at
             FROM raw_materials
             WHERE provider_id = ?
             ORDER BY material_id ASC`,
            [providerId]
        );

        return res.status(200).json({
            materials: rows
        });
    } catch (error) {
        return sendServerError(
            res,
            'Error fetching materials',
            error
        );
    }
});

// --------------------------------------------------
// 7. Add a raw material or increase existing stock
// --------------------------------------------------

router.post('/materials', providerOnly, async (req, res) => {
    const body = req.body || {};

    const {
        provider_id,
        material_name,
        name,
        unit = 'kg',
        current_stock = 0,
        min_stock = 0
    } = body;

    const providerId = Number(provider_id);
    const materialName =
        typeof material_name === 'string'
            ? material_name.trim()
            : typeof name === 'string'
                ? name.trim()
                : '';

    const stock = Number(current_stock);
    const minimumStock = Number(min_stock);

    if (
        !isPositiveInteger(providerId) ||
        !materialName ||
        !isNonNegativeNumber(current_stock) ||
        !isNonNegativeNumber(min_stock) ||
        !Number.isFinite(stock) ||
        !Number.isFinite(minimumStock) ||
        stock > MAX_QUANTITY ||
        minimumStock > MAX_QUANTITY ||
        typeof unit !== 'string' ||
        !unit.trim()
    ) {
        return res.status(400).json({
            error: 'يرجى إدخال بيانات صحيحة للمادة الخام.'
        });
    }

    let conn;

    try {
        conn = await db.getConnection();
        await conn.beginTransaction();

        const [existingRows] = await conn.query(
            `SELECT material_id, current_stock
             FROM raw_materials
             WHERE provider_id = ?
               AND name = ?
             LIMIT 1
             FOR UPDATE`,
            [
                providerId,
                materialName
            ]
        );

        if (existingRows.length > 0) {
            const existingStock =
                Number(existingRows[0].current_stock);

            const newStock = existingStock + stock;

            if (
                !Number.isFinite(newStock) ||
                newStock > MAX_QUANTITY
            ) {
                await conn.rollback();

                return res.status(400).json({
                    error: 'رصيد المادة بعد الإضافة يتجاوز الحد المسموح.'
                });
            }

            await conn.query(
                `UPDATE raw_materials
                 SET current_stock = ?,
                     min_stock = ?,
                     unit = ?,
                     updated_at = NOW()
                 WHERE material_id = ?
                   AND provider_id = ?`,
                [
                    newStock,
                    minimumStock,
                    unit.trim(),
                    existingRows[0].material_id,
                    providerId
                ]
            );

            await conn.commit();

            return res.status(200).json({
                message: 'تم تحديث رصيد المادة الخام بنجاح.',
                material_id: existingRows[0].material_id,
                current_stock: newStock,
                min_stock: minimumStock
            });
        }

        const [insertResult] = await conn.query(
            `INSERT INTO raw_materials
                (
                    provider_id,
                    name,
                    unit,
                    current_stock,
                    min_stock,
                    updated_at
                )
             VALUES (?, ?, ?, ?, ?, NOW())`,
            [
                providerId,
                materialName,
                unit.trim(),
                stock,
                minimumStock
            ]
        );

        await conn.commit();

        return res.status(201).json({
            message: 'تمت إضافة المادة الخام بنجاح.',
            material_id: insertResult.insertId,
            current_stock: stock,
            min_stock: minimumStock
        });
    } catch (error) {
        if (conn) {
            try {
                await conn.rollback();
            } catch (rollbackError) {
                console.error(
                    'Material rollback failed:',
                    rollbackError
                );
            }
        }

        return sendServerError(
            res,
            'Error saving material',
            error
        );
    } finally {
        if (conn) {
            conn.release();
        }
    }
});

// --------------------------------------------------
// 8. Get recipes belonging to a provider
// --------------------------------------------------

router.get('/recipes/:providerId', providerOnly, async (req, res) => {
    const providerId = Number(req.params.providerId);

    if (!isPositiveInteger(providerId)) {
        return res.status(400).json({
            error: 'معرّف المزود غير صالح.'
        });
    }

    try {
        const [rows] = await db.query(
            `SELECT
                r.recipe_id,
                r.meal_key,
                r.material_id,
                r.quantity_per_unit,
                m.name AS material_name,
                m.unit
             FROM recipes r
             INNER JOIN raw_materials m
                ON r.material_id = m.material_id
             WHERE m.provider_id = ?
             ORDER BY r.meal_key ASC, r.recipe_id ASC`,
            [providerId]
        );

        return res.status(200).json({
            recipes: rows
        });
    } catch (error) {
        return sendServerError(
            res,
            'Error fetching recipes',
            error
        );
    }
});

// --------------------------------------------------
// 9. Add or update a recipe component
// --------------------------------------------------

router.post('/recipes', providerOnly, async (req, res) => {
    const body = req.body || {};

    const {
        provider_id,
        meal_key,
        material_id,
        quantity_per_unit
    } = body;

    const providerId = Number(provider_id);
    const materialId = Number(material_id);
    const quantityPerUnit = Number(quantity_per_unit);

    if (
        !isPositiveInteger(providerId) ||
        !isPositiveInteger(materialId) ||
        typeof meal_key !== 'string' ||
        !meal_key.trim() ||
        !Number.isFinite(quantityPerUnit) ||
        quantityPerUnit <= 0 ||
        quantityPerUnit > MAX_QUANTITY
    ) {
        return res.status(400).json({
            error: 'يرجى تحديد المزود والوجبة والمادة وكمية صحيحة أكبر من صفر.'
        });
    }

    const normalizedMeal = meal_key.trim().toLowerCase();

    let conn;

    try {
        conn = await db.getConnection();
        await conn.beginTransaction();

        // Ensure the material belongs to the specified provider.
        const [materialRows] = await conn.query(
            `SELECT material_id
             FROM raw_materials
             WHERE material_id = ?
               AND provider_id = ?
             LIMIT 1
             FOR UPDATE`,
            [
                materialId,
                providerId
            ]
        );

        if (materialRows.length === 0) {
            await conn.rollback();

            return res.status(404).json({
                error: 'المادة الخام غير موجودة أو لا تتبع هذا المزود.'
            });
        }

        const [existingRows] = await conn.query(
            `SELECT r.recipe_id
             FROM recipes r
             INNER JOIN raw_materials m
                ON r.material_id = m.material_id
             WHERE r.meal_key = ?
               AND r.material_id = ?
               AND m.provider_id = ?
             LIMIT 1
             FOR UPDATE`,
            [
                normalizedMeal,
                materialId,
                providerId
            ]
        );

        if (existingRows.length > 0) {
            const recipeId = existingRows[0].recipe_id;

            await conn.query(
                `UPDATE recipes
                 SET quantity_per_unit = ?
                 WHERE recipe_id = ?`,
                [
                    quantityPerUnit,
                    recipeId
                ]
            );

            await conn.commit();

            return res.status(200).json({
                message: 'تم تحديث كمية المكون في الوصفة بنجاح.',
                recipe_id: recipeId
            });
        }

        const [insertResult] = await conn.query(
            `INSERT INTO recipes
                (meal_key, material_id, quantity_per_unit)
             VALUES (?, ?, ?)`,
            [
                normalizedMeal,
                materialId,
                quantityPerUnit
            ]
        );

        await conn.commit();

        return res.status(201).json({
            message: 'تم ربط المكون بوصفة الوجبة بنجاح.',
            recipe_id: insertResult.insertId
        });
    } catch (error) {
        if (conn) {
            try {
                await conn.rollback();
            } catch (rollbackError) {
                console.error(
                    'Recipe rollback failed:',
                    rollbackError
                );
            }
        }

        return sendServerError(
            res,
            'Error saving recipe',
            error
        );
    } finally {
        if (conn) {
            conn.release();
        }
    }
});

// --------------------------------------------------
// Edit / delete helpers
// --------------------------------------------------

// Runs work inside a transaction. work() returns [status, body].
async function inTransaction(res, label, work) {
    let conn;

    try {
        conn = await db.getConnection();
        await conn.beginTransaction();

        const [status, body] = await work(conn);

        if (status < 400) {
            await conn.commit();
        } else {
            await conn.rollback();
        }

        return res.status(status).json(body);
    } catch (error) {
        if (conn) {
            try {
                await conn.rollback();
            } catch (rollbackError) {
                console.error(`${label} rollback failed:`, rollbackError);
            }
        }

        return sendServerError(res, label, error);
    } finally {
        if (conn) {
            conn.release();
        }
    }
}

const invalid = (res) => res.status(400).json({ error: 'بيانات غير صحيحة.' });

// All sales rows of one meal on one day (POST /sales may create several).
async function findSales(conn, providerId, mealKey, saleDate) {
    const [rows] = await conn.query(
        `SELECT sold_qty FROM daily_sales_history
         WHERE provider_id = ? AND meal_key = ? AND DATE(sale_date) = ?
         FOR UPDATE`,
        [providerId, mealKey, saleDate]
    );

    return {
        count: rows.length,
        sold: rows.reduce((sum, row) => sum + Number(row.sold_qty), 0)
    };
}

async function deleteSales(conn, providerId, mealKey, saleDate) {
    await conn.query(
        `DELETE FROM daily_sales_history
         WHERE provider_id = ? AND meal_key = ? AND DATE(sale_date) = ?`,
        [providerId, mealKey, saleDate]
    );
}

// soldDelta > 0 deducts more stock, soldDelta < 0 returns stock.
// Returns the name of the first material with insufficient stock, or null.
async function adjustStock(conn, providerId, mealKey, soldDelta) {
    if (soldDelta === 0) return null;

    const [items] = await conn.query(
        `SELECT r.material_id, r.quantity_per_unit, m.current_stock, m.name
         FROM recipes r
         INNER JOIN raw_materials m ON m.material_id = r.material_id
         WHERE r.meal_key = ? AND m.provider_id = ?
         FOR UPDATE`,
        [mealKey, providerId]
    );

    const short = items.find(
        (item) => soldDelta * Number(item.quantity_per_unit) > Number(item.current_stock)
    );

    if (short) return short.name;

    for (const item of items) {
        await conn.query(
            `UPDATE raw_materials
             SET current_stock = current_stock - ?, updated_at = NOW()
             WHERE material_id = ? AND provider_id = ?`,
            [soldDelta * Number(item.quantity_per_unit), item.material_id, providerId]
        );
    }

    return null;
}

// --------------------------------------------------
// Edit / delete raw materials
// --------------------------------------------------

router.put('/materials/:materialId', providerOnly, async (req, res) => {
    const body = req.body || {};
    const materialId = Number(req.params.materialId);
    const providerId = Number(body.provider_id);
    const name = typeof body.material_name === 'string' ? body.material_name.trim() : '';
    const unit = typeof body.unit === 'string' ? body.unit.trim() : '';
    const hasMin = body.min_stock !== undefined && body.min_stock !== null;

    if (
        !isPositiveInteger(materialId) ||
        !isPositiveInteger(providerId) ||
        !name ||
        !unit ||
        !isNonNegativeNumber(body.current_stock) ||
        Number(body.current_stock) > MAX_QUANTITY ||
        (hasMin && (!isNonNegativeNumber(body.min_stock) || Number(body.min_stock) > MAX_QUANTITY))
    ) {
        return invalid(res);
    }

    return inTransaction(res, 'Error updating material', async (conn) => {
        const [duplicate] = await conn.query(
            `SELECT material_id FROM raw_materials
             WHERE provider_id = ? AND name = ? AND material_id <> ? LIMIT 1`,
            [providerId, name, materialId]
        );

        if (duplicate.length) return [409, { error: 'توجد مادة أخرى بنفس الاسم.' }];

        const [result] = await conn.query(
            `UPDATE raw_materials
             SET name = ?, unit = ?, current_stock = ?,
                 min_stock = COALESCE(?, min_stock), updated_at = NOW()
             WHERE material_id = ? AND provider_id = ?`,
            [name, unit, Number(body.current_stock), hasMin ? Number(body.min_stock) : null, materialId, providerId]
        );

        if (!result.affectedRows) return [404, { error: 'المادة غير موجودة.' }];

        return [200, { message: 'تم تعديل المادة بنجاح.' }];
    });
});

router.delete('/materials/:materialId', providerOnly, async (req, res) => {
    const materialId = Number(req.params.materialId);
    const providerId = Number(req.query.provider_id);

    if (!isPositiveInteger(materialId) || !isPositiveInteger(providerId)) {
        return invalid(res);
    }

    return inTransaction(res, 'Error deleting material', async (conn) => {
        const [owned] = await conn.query(
            `SELECT material_id FROM raw_materials
             WHERE material_id = ? AND provider_id = ? FOR UPDATE`,
            [materialId, providerId]
        );

        if (!owned.length) return [404, { error: 'المادة غير موجودة.' }];

        const [used] = await conn.query(
            'SELECT recipe_id FROM recipes WHERE material_id = ? LIMIT 1',
            [materialId]
        );

        if (used.length && req.query.cascade !== '1') {
            return [409, { error: 'المادة مستخدمة في وصفات.' }];
        }

        await conn.query('DELETE FROM recipes WHERE material_id = ?', [materialId]);
        await conn.query('DELETE FROM raw_materials WHERE material_id = ?', [materialId]);

        return [200, { message: 'تم حذف المادة.' }];
    });
});

// --------------------------------------------------
// Edit / delete recipe components
// --------------------------------------------------

router.put('/recipes/:materialId', providerOnly, async (req, res) => {
    const body = req.body || {};
    const materialId = Number(req.params.materialId);
    const providerId = Number(body.provider_id);
    const mealKey = typeof body.meal_key === 'string' ? body.meal_key.trim().toLowerCase() : '';

    if (
        !isPositiveInteger(materialId) ||
        !isPositiveInteger(providerId) ||
        !mealKey ||
        !isPositiveNumber(body.quantity_per_unit) ||
        Number(body.quantity_per_unit) > MAX_QUANTITY
    ) {
        return invalid(res);
    }

    try {
        const [result] = await db.query(
            `UPDATE recipes r
             INNER JOIN raw_materials m ON m.material_id = r.material_id
             SET r.quantity_per_unit = ?
             WHERE r.material_id = ? AND r.meal_key = ? AND m.provider_id = ?`,
            [Number(body.quantity_per_unit), materialId, mealKey, providerId]
        );

        if (!result.affectedRows) return res.status(404).json({ error: 'المكوّن غير موجود.' });

        return res.status(200).json({ message: 'تم تعديل المكوّن.' });
    } catch (error) {
        return sendServerError(res, 'Error updating recipe', error);
    }
});

router.delete('/recipes/:materialId', providerOnly, async (req, res) => {
    const materialId = Number(req.params.materialId);
    const providerId = Number(req.query.provider_id);
    const mealKey = typeof req.query.meal_key === 'string' ? req.query.meal_key.trim().toLowerCase() : '';

    if (!isPositiveInteger(materialId) || !isPositiveInteger(providerId) || !mealKey) {
        return invalid(res);
    }

    try {
        const [result] = await db.query(
            `DELETE r FROM recipes r
             INNER JOIN raw_materials m ON m.material_id = r.material_id
             WHERE r.material_id = ? AND r.meal_key = ? AND m.provider_id = ?`,
            [materialId, mealKey, providerId]
        );

        if (!result.affectedRows) return res.status(404).json({ error: 'المكوّن غير موجود.' });

        return res.status(200).json({ message: 'تم حذف المكوّن.' });
    } catch (error) {
        return sendServerError(res, 'Error deleting recipe', error);
    }
});

// --------------------------------------------------
// List / edit / delete daily sales
// --------------------------------------------------

router.get('/sales/:providerId', providerOnly, async (req, res) => {
    const providerId = Number(req.params.providerId);

    if (!isPositiveInteger(providerId)) return invalid(res);

    try {
        const [rows] = await db.query(
            `SELECT meal_key,
                    DATE_FORMAT(sale_date, '%Y-%m-%d') AS day,
                    SUM(prepared_qty) AS prepared_qty,
                    SUM(sold_qty) AS sold_qty
             FROM daily_sales_history
             WHERE provider_id = ?
             GROUP BY meal_key, day
             ORDER BY day DESC, meal_key ASC
             LIMIT 200`,
            [providerId]
        );

        return res.status(200).json({
            sales: rows.map((row) => ({
                meal_key: row.meal_key,
                sale_date: row.day,
                prepared_qty: Number(row.prepared_qty),
                sold_qty: Number(row.sold_qty)
            }))
        });
    } catch (error) {
        return sendServerError(res, 'Error fetching sales', error);
    }
});

router.put('/sales', providerOnly, async (req, res) => {
    const body = req.body || {};
    const providerId = Number(body.provider_id);
    const mealKey = typeof body.meal_key === 'string' ? body.meal_key.trim().toLowerCase() : '';
    const saleDate = body.sale_date;
    const preparedQty = Number(body.prepared_qty);
    const soldQty = Number(body.sold_qty);

    if (
        !isPositiveInteger(providerId) ||
        !mealKey ||
        !isValidSqlDate(saleDate) ||
        !isNonNegativeNumber(body.prepared_qty) ||
        !isNonNegativeNumber(body.sold_qty) ||
        !Number.isSafeInteger(preparedQty) ||
        !Number.isSafeInteger(soldQty) ||
        preparedQty > MAX_QUANTITY ||
        soldQty > preparedQty
    ) {
        return invalid(res);
    }

    return inTransaction(res, 'Error updating sales', async (conn) => {
        const old = await findSales(conn, providerId, mealKey, saleDate);

        if (!old.count) return [404, { error: 'السجل غير موجود.' }];

        const short = await adjustStock(conn, providerId, mealKey, soldQty - old.sold);

        if (short) return [409, { error: `المخزون غير كافٍ للمادة: ${short}` }];

        await deleteSales(conn, providerId, mealKey, saleDate);
        await conn.query(
            `INSERT INTO daily_sales_history
                (provider_id, meal_key, sale_date, day_of_week, prepared_qty, sold_qty)
             VALUES (?, ?, ?, DAYOFWEEK(?), ?, ?)`,
            [providerId, mealKey, saleDate, saleDate, preparedQty, soldQty]
        );

        return [200, { message: 'تم تعديل السجل وتحديث المخزون.' }];
    });
});

router.delete('/sales', providerOnly, async (req, res) => {
    const providerId = Number(req.query.provider_id);
    const mealKey = typeof req.query.meal_key === 'string' ? req.query.meal_key.trim().toLowerCase() : '';
    const saleDate = req.query.sale_date;

    if (!isPositiveInteger(providerId) || !mealKey || !isValidSqlDate(saleDate)) {
        return invalid(res);
    }

    return inTransaction(res, 'Error deleting sales', async (conn) => {
        const old = await findSales(conn, providerId, mealKey, saleDate);

        if (!old.count) return [404, { error: 'السجل غير موجود.' }];

        await adjustStock(conn, providerId, mealKey, -old.sold);
        await deleteSales(conn, providerId, mealKey, saleDate);

        return [200, { message: 'تم حذف السجل وإرجاع المواد إلى المخزون.' }];
    });
});

// --------------------------------------------------
// 10. Get saved forecasts for a provider
// --------------------------------------------------

router.get('/:providerId', providerOnly, async (req, res) => {
    const providerId = Number(req.params.providerId);
    const { targetDate } = req.query;

    if (!isPositiveInteger(providerId)) {
        return res.status(400).json({
            error: 'معرّف المزود غير صالح.'
        });
    }

    if (targetDate && !isValidSqlDate(targetDate)) {
        return res.status(400).json({
            error: 'تاريخ التوقع غير صالح.'
        });
    }

    try {
        let query = `
            SELECT
                forecast_id,
                provider_id,
                target_date,
                meal_key,
                predicted_orders,
                recommended_purchase_qty,
                expected_surplus_qty,
                created_at
            FROM daily_forecasts
            WHERE provider_id = ?
        `;

        const params = [providerId];

        if (targetDate) {
            query += ' AND target_date = ?';
            params.push(targetDate);
        }

        query += `
            ORDER BY target_date DESC, forecast_id DESC
        `;

        const [rows] = await db.query(query, params);

        return res.status(200).json({
            forecasts: rows
        });
    } catch (error) {
        return sendServerError(
            res,
            'Error fetching forecasts',
            error
        );
    }
});

module.exports = router;