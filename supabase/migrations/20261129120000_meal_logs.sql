-- =============================================================================
-- Migration: meal log for the food scan (Utilities > Food scan)
--
-- One meal_logs row per saved meal: the foods on the plate (items) and its totals. log_date is the
-- player's own calendar day (sent by the app), so "today" follows their time zone. Totals are worked
-- out on the phone from src/features/nutrition/foodData.generated.ts; the ranges below only reject
-- nonsense. Players can only read, add and delete their own meals. Guests keep theirs on the device.
-- Safe to run more than once.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.meal_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  log_date DATE NOT NULL,
  meal TEXT NOT NULL CHECK (meal IN ('breakfast', 'lunch', 'snack', 'dinner')),
  source TEXT NOT NULL DEFAULT 'scan' CHECK (source IN ('scan', 'manual')),
  -- [{ "food_id": 37, "name": "Idli", "servings": 3, "quantity": 120, "unit": "g", "calories": 162 }, ...]
  items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 30),
  calories NUMERIC(7, 1) NOT NULL CHECK (calories BETWEEN 0 AND 20000),
  protein NUMERIC(6, 1) NOT NULL DEFAULT 0 CHECK (protein BETWEEN 0 AND 2000),
  carbohydrates NUMERIC(6, 1) NOT NULL DEFAULT 0 CHECK (carbohydrates BETWEEN 0 AND 3000),
  total_fat NUMERIC(6, 1) NOT NULL DEFAULT 0 CHECK (total_fat BETWEEN 0 AND 2000),
  dietary_fibre NUMERIC(6, 1) NOT NULL DEFAULT 0 CHECK (dietary_fibre BETWEEN 0 AND 1000),
  sugar NUMERIC(6, 1) NOT NULL DEFAULT 0 CHECK (sugar BETWEEN 0 AND 2000),
  sodium NUMERIC(8, 1) NOT NULL DEFAULT 0 CHECK (sodium BETWEEN 0 AND 100000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS meal_logs_user_date_idx
  ON public.meal_logs (user_id, log_date DESC, created_at DESC);

ALTER TABLE public.meal_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Players read their own meals" ON public.meal_logs;
CREATE POLICY "Players read their own meals"
  ON public.meal_logs FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Players add their own meals" ON public.meal_logs;
CREATE POLICY "Players add their own meals"
  ON public.meal_logs FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Players delete their own meals" ON public.meal_logs;
CREATE POLICY "Players delete their own meals"
  ON public.meal_logs FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.meal_logs FROM anon;
GRANT SELECT, INSERT, DELETE ON public.meal_logs TO authenticated;
