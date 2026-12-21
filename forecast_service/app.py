import gc
import logging
import os
import ssl
from datetime import date, timedelta
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import pymysql
from pymysql.cursors import DictCursor
import pandas as pd
from dotenv import load_dotenv

load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("forecast_service")

app = FastAPI(title="Meal & Raw Material Forecasting Service")

allowed_origins_env = os.getenv(
    "ALLOWED_ORIGINS",
    "https://smartjo.online,http://localhost:3000,http://127.0.0.1:5500",
)
allowed_origins = [o.strip() for o in allowed_origins_env.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ForecastRequest(BaseModel):
    provider_id: int
    target_date: str | None = None  # YYYY-MM-DD (الافتراضي: غداً)
    safety_factor: float = Field(default=0.10, ge=0.0, le=2.0)


def _build_ssl_context() -> ssl.SSLContext:
    ssl_ca = os.getenv("DB_SSL_CA", "").strip()
    if ssl_ca:
        ctx = ssl.create_default_context(cafile=ssl_ca)
    else:
        ctx = ssl.create_default_context()
        default_ca = "/etc/ssl/certs/ca-certificates.crt"
        if os.path.exists(default_ca):
            ctx.load_verify_locations(cafile=default_ca)

    ssl_verify = os.getenv("DB_SSL_VERIFY", "true").lower() in ("1", "true", "yes")
    if ssl_verify:
        ctx.check_hostname = True
        ctx.verify_mode = ssl.CERT_REQUIRED
    else:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    return ctx


def get_db_connection():
    host = os.getenv("DB_HOST", "localhost")
    port = int(os.getenv("DB_PORT", "3306"))
    ssl_disabled = os.getenv("DB_SSL_DISABLED", "false").lower() in ("1", "true", "yes")

    connect_kwargs = {
        "host": host,
        "port": port,
        "user": os.getenv("DB_USER", "root"),
        "password": os.getenv("DB_PASSWORD", ""),
        "database": os.getenv("DB_NAME", "surplus_food_db"),
        "connect_timeout": int(os.getenv("DB_CONNECT_TIMEOUT", "10")),
        "cursorclass": DictCursor,
        "autocommit": False,
    }

    if not ssl_disabled and host not in ("localhost", "127.0.0.1"):
        connect_kwargs["ssl"] = _build_ssl_context()

    return pymysql.connect(**connect_kwargs)


def _moving_average_fallback(df_clean: pd.DataFrame) -> float:
    recent_vals = df_clean.tail(7)["y"].astype(float)
    if recent_vals.empty:
        return 0.0
    # متوسط أُسّي خفيف لتقليل حساسية الذاكرة
    ewm_val = recent_vals.ewm(span=min(7, len(recent_vals)), adjust=False).mean().iloc[-1]
    return max(0.0, float(ewm_val))


def predict_meal_demand(df_meal: pd.DataFrame, target_dt: date) -> float:
    """التنبؤ بطلبات الوجبة عبر المتوسط الأُسّي افتراضياً أو Prophet عند تفعيله صراحةً."""
    if df_meal.empty:
        return 0.0

    df_clean = df_meal[["sale_date", "sold_qty"]].copy()
    df_clean["ds"] = pd.to_datetime(df_clean["sale_date"])
    df_clean["y"] = df_clean["sold_qty"].clip(lower=0).astype(float)
    df_clean = df_clean.groupby("ds", as_index=False)["y"].sum().sort_values("ds")

    use_prophet = os.getenv("USE_PROPHET", "false").lower() in ("1", "true", "yes")
    if not use_prophet or len(df_clean) < 14:
        return _moving_average_fallback(df_clean)

    try:
        from prophet import Prophet

        model = Prophet(
            daily_seasonality=False,
            weekly_seasonality=True,
            yearly_seasonality=False,
        )
        model.fit(df_clean[["ds", "y"]])

        future_df = pd.DataFrame({"ds": [pd.to_datetime(target_dt)]})
        forecast_df = model.predict(future_df)
        yhat = float(forecast_df.iloc[0]["yhat"])
        del model, future_df, forecast_df
        return max(0.0, yhat)
    except Exception:
        logger.warning("Prophet fallback to EWM triggered for target_date=%s", target_dt, exc_info=True)
        return _moving_average_fallback(df_clean)
    finally:
        del df_clean
        gc.collect()


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "forecast_service"}


@app.post("/api/forecast/generate")
def generate_forecast(req: ForecastRequest):
    try:
        target_dt = (
            date.fromisoformat(req.target_date)
            if req.target_date
            else (date.today() + timedelta(days=1))
        )
    except ValueError:
        raise HTTPException(status_code=400, detail="صيغة target_date يجب أن تكون YYYY-MM-DD")

    conn = None
    cursor = None
    try:
        conn = get_db_connection()
        cursor = conn.cursor()

        lookback_days = int(os.getenv("FORECAST_LOOKBACK_DAYS", "365"))
        cutoff_date = target_dt - timedelta(days=lookback_days)

        cursor.execute(
            """
            SELECT meal_key, sale_date, prepared_qty, sold_qty
            FROM daily_sales_history
            WHERE provider_id = %s AND sale_date >= %s
            ORDER BY sale_date ASC
            """,
            (req.provider_id, str(cutoff_date)),
        )
        sales_rows = cursor.fetchall()

        if not sales_rows:
            return {
                "provider_id": req.provider_id,
                "target_date": str(target_dt),
                "message": "لا توجد بيانات مبيعات تاريخية كافية بعد",
                "meal_forecasts": [],
                "raw_materials_to_buy": [],
            }

        df_sales = pd.DataFrame(sales_rows)
        unique_meals = df_sales["meal_key"].unique().tolist()
        del sales_rows

        cursor.execute(
            """
            SELECT material_id, name, unit, current_stock, min_stock
            FROM raw_materials
            WHERE provider_id = %s
            """,
            (req.provider_id,),
        )
        materials = {row["material_id"]: row for row in cursor.fetchall()}

        # ربط الوصفات بالمزوّد عبر raw_materials.provider_id
        cursor.execute(
            """
            SELECT r.meal_key, r.material_id, r.quantity_per_unit
            FROM recipes r
            INNER JOIN raw_materials m ON r.material_id = m.material_id
            WHERE m.provider_id = %s
            """,
            (req.provider_id,),
        )
        recipe_rows = cursor.fetchall()

        needed_raw_qty: dict[int, float] = {mid: 0.0 for mid in materials}
        meal_forecasts = []

        for meal_key in unique_meals:
            meal_df = df_sales[df_sales["meal_key"] == meal_key]
            predicted_orders_raw = predict_meal_demand(meal_df, target_dt)
            predicted_orders = int(round(predicted_orders_raw))

            recent_df = meal_df.tail(14)
            surplus_series = (recent_df["prepared_qty"] - recent_df["sold_qty"]).clip(lower=0)
            avg_surplus = max(0, int(round(surplus_series.mean())))

            meal_forecasts.append(
                {
                    "meal_key": meal_key,
                    "predicted_orders": predicted_orders,
                    "expected_surplus_qty": avg_surplus,
                }
            )

            for r in recipe_rows:
                if r["meal_key"] == meal_key and r["material_id"] in needed_raw_qty:
                    needed_raw_qty[r["material_id"]] += (
                        predicted_orders_raw * float(r["quantity_per_unit"])
                    )

            del meal_df, recent_df, surplus_series
            gc.collect()

        del df_sales
        gc.collect()

        raw_materials_to_buy = []

        for mid, mat in materials.items():
            gross_needed = needed_raw_qty[mid] * (1.0 + float(req.safety_factor))
            current_stock = float(mat["current_stock"])
            min_stock = float(mat["min_stock"])
            target_stock = max(min_stock, gross_needed)
            purchase_qty = max(0.0, round(target_stock - current_stock, 3))

            raw_materials_to_buy.append(
                {
                    "material_id": mid,
                    "name": mat["name"],
                    "unit": mat["unit"],
                    "current_stock": current_stock,
                    "estimated_needed_with_safety": round(gross_needed, 3),
                    "recommended_purchase_qty": purchase_qty,
                }
            )

        upsert_forecast_sql = """
            INSERT INTO daily_forecasts
                (provider_id, target_date, meal_key, predicted_orders, expected_surplus_qty)
            VALUES (%s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
                predicted_orders = VALUES(predicted_orders),
                expected_surplus_qty = VALUES(expected_surplus_qty)
        """
        for mf in meal_forecasts:
            cursor.execute(
                upsert_forecast_sql,
                (
                    req.provider_id,
                    str(target_dt),
                    mf["meal_key"],
                    mf["predicted_orders"],
                    mf["expected_surplus_qty"],
                ),
            )

        conn.commit()

        return {
            "provider_id": req.provider_id,
            "target_date": str(target_dt),
            "meal_forecasts": meal_forecasts,
            "raw_materials_to_buy": raw_materials_to_buy,
        }

    except HTTPException:
        raise
    except Exception:
        if conn is not None:
            try:
                conn.rollback()
            except Exception:
                pass
        logger.exception("Failed to generate forecast for provider_id=%s", req.provider_id)
        raise HTTPException(status_code=500, detail="حدث خطأ داخلي أثناء توليد التنبؤ")
    finally:
        if cursor is not None:
            try:
                cursor.close()
            except Exception:
                pass
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass