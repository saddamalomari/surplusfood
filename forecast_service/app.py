import os
from datetime import date, timedelta
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import mysql.connector
import pandas as pd
from prophet import Prophet
from dotenv import load_dotenv

load_dotenv()

app = FastAPI(title="Meal & Raw Material Forecasting Service")


class ForecastRequest(BaseModel):
    provider_id: int
    target_date: str | None = None  # YYYY-MM-DD (الافتراضي: غداً)
    safety_factor: float = 0.10      # هامش أمان افتراضي 10%


def get_db_connection():
    return mysql.connector.connect(
        host=os.getenv("DB_HOST", "localhost"),
        port=int(os.getenv("DB_PORT", "3306")),
        user=os.getenv("DB_USER", "root"),
        password=os.getenv("DB_PASSWORD", ""),
        database=os.getenv("DB_NAME", "surplus_food_db"),
    )


def predict_meal_demand(df_meal: pd.DataFrame, target_dt: date) -> int:
    """التنبؤ بطلبات الوجبة لليوم المستهدف عبر Prophet أو المتوسط المتحرك للبيانات القصيرة."""
    if df_meal.empty:
        return 0

    df_clean = df_meal[["sale_date", "sold_qty"]].copy()
    df_clean["ds"] = pd.to_datetime(df_clean["sale_date"])
    df_clean["y"] = df_clean["sold_qty"].astype(float)
    df_clean = df_clean.groupby("ds", as_index=False)["y"].sum().sort_values("ds")

    if len(df_clean) < 14:
        avg_recent = df_clean.tail(7)["y"].mean()
        return max(0, int(round(avg_recent)))

    model = Prophet(
        daily_seasonality=False,
        weekly_seasonality=True,
        yearly_seasonality=False,
    )
    model.fit(df_clean[["ds", "y"]])

    future_df = pd.DataFrame({"ds": [pd.to_datetime(target_dt)]})
    forecast_df = model.predict(future_df)
    yhat = float(forecast_df.iloc[0]["yhat"])
    return max(0, int(round(yhat)))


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
        cursor = conn.cursor(dictionary=True)

        cursor.execute(
            """
            SELECT meal_key, sale_date, prepared_qty, sold_qty
            FROM daily_sales_history
            WHERE provider_id = %s
            ORDER BY sale_date ASC
            """,
            (req.provider_id,),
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

        cursor.execute(
            """
            SELECT material_id, name, unit, current_stock, min_stock
            FROM raw_materials
            WHERE provider_id = %s
            """,
            (req.provider_id,),
        )
        materials = {row["material_id"]: row for row in cursor.fetchall()}

        cursor.execute("SELECT meal_key, material_id, quantity_per_unit FROM recipes")
        recipe_rows = cursor.fetchall()

        needed_raw_qty: dict[int, float] = {mid: 0.0 for mid in materials}
        meal_forecasts = []

        for meal_key in unique_meals:
            meal_df = df_sales[df_sales["meal_key"] == meal_key]
            predicted_orders = predict_meal_demand(meal_df, target_dt)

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
                        predicted_orders * float(r["quantity_per_unit"])
                    )

        raw_materials_to_buy = []
        total_recommended_purchase = 0.0

        for mid, mat in materials.items():
            gross_needed = needed_raw_qty[mid] * (1.0 + float(req.safety_factor))
            current_stock = float(mat["current_stock"])
            min_stock = float(mat["min_stock"])
            purchase_qty = max(0.0, round((gross_needed + min_stock) - current_stock, 3))
            total_recommended_purchase += purchase_qty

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

        upsert_sql = """
            INSERT INTO daily_forecasts
                (provider_id, target_date, meal_key, predicted_orders, recommended_purchase_qty, expected_surplus_qty)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
                predicted_orders = VALUES(predicted_orders),
                recommended_purchase_qty = VALUES(recommended_purchase_qty),
                expected_surplus_qty = VALUES(expected_surplus_qty)
        """
        for mf in meal_forecasts:
            cursor.execute(
                upsert_sql,
                (
                    req.provider_id,
                    str(target_dt),
                    mf["meal_key"],
                    mf["predicted_orders"],
                    round(total_recommended_purchase, 3),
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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        if cursor:
            cursor.close()
        if conn and conn.is_connected():
            conn.close()