// Pure logic for the food scan (no imports, erasable TypeScript only, so Node can run it directly:
// see nutritionLogic.test.mjs). The food table is foodData.generated.ts; the detector runs in a WebView
// (foodEngineSource.ts, foodScannerHtml.ts).

export type NutrientKey = 'calories' | 'protein' | 'carbohydrates' | 'total_fat' | 'dietary_fibre' | 'sugar' | 'sodium';
export type Nutrients = Record<NutrientKey, number>;

export const NUTRIENT_KEYS: NutrientKey[] = ['calories', 'protein', 'carbohydrates', 'total_fat', 'dietary_fibre', 'sugar', 'sodium'];

export const NUTRIENT_META: Record<NutrientKey, { label: string; unit: string }> = {
  calories: { label: 'Calories', unit: 'kcal' },
  protein: { label: 'Protein', unit: 'g' },
  carbohydrates: { label: 'Carbs', unit: 'g' },
  total_fat: { label: 'Fat', unit: 'g' },
  dietary_fibre: { label: 'Fibre', unit: 'g' },
  sugar: { label: 'Sugar', unit: 'g' },
  sodium: { label: 'Sodium', unit: 'mg' },
};

/**
 * A usual portion. 'piece': one item weighing `amount` g (min..max); 'vessel': a usual bowl or cup holding
 * `amount` g or ml; 'serving': a usual plate mound of `amount` g.
 */
export interface FoodPortion {
  kind: 'piece' | 'vessel' | 'serving';
  amount: number;
  min?: number;
  max?: number;
  vessel?: string;
  vesselMl?: number;
}

export interface FoodInfo {
  /** The detector's class id. */
  id: number;
  name: string;
  /** 'ml' for drinks: per100 is then per 100 ml. */
  unit: 'g' | 'ml';
  per100: Nutrients;
  portion: FoodPortion;
}

/** One detector box, in the photo's pixels. */
export interface FoodDetection {
  classId: number;
  score: number;
  box: [number, number, number, number];
  /** The box's best classes, best first (the first is classId). */
  alts: { classId: number; score: number }[];
}

/** One line on the plate. */
export interface PlateItem {
  key: string;
  foodId: number;
  /** Pieces for 'piece' foods, otherwise portions (bowls, cups or servings). */
  servings: number;
  /** Best detector score, or undefined when added by hand. */
  confidence?: number;
  /** Indexes into the detections list that this line came from. */
  detections: number[];
  /** Other likely foods for this line, best first. */
  alts: number[];
}

export function emptyNutrients(): Nutrients {
  return { calories: 0, protein: 0, carbohydrates: 0, total_fat: 0, dietary_fibre: 0, sugar: 0, sodium: 0 };
}

/** Grams (or ml) eaten. */
export function quantityOf(food: FoodInfo, servings: number): number {
  return Math.max(0, food.portion.amount * servings);
}

/** Nutrients in `servings` portions: N = quantity / 100 * N per 100. */
export function nutrientsFor(food: FoodInfo, servings: number): Nutrients {
  const factor = quantityOf(food, servings) / 100;
  const out = emptyNutrients();
  for (const k of NUTRIENT_KEYS) out[k] = food.per100[k] * factor;
  return out;
}

export function addNutrients(a: Nutrients, b: Nutrients): Nutrients {
  const out = emptyNutrients();
  for (const k of NUTRIENT_KEYS) out[k] = a[k] + b[k];
  return out;
}

export function plateTotals(items: PlateItem[], foods: FoodInfo[]): Nutrients {
  let total = emptyNutrients();
  for (const item of items) {
    const food = foods[item.foodId];
    if (food) total = addNutrients(total, nutrientsFor(food, item.servings));
  }
  return total;
}

/** Whole pieces for countable foods, half portions otherwise. */
export function servingStep(food: FoodInfo): number {
  return food.portion.kind === 'piece' ? 1 : 0.5;
}

export const MAX_SERVINGS = 20;

export function stepServings(food: FoodInfo, servings: number, direction: 1 | -1): number {
  const step = servingStep(food);
  const next = Math.round((servings + direction * step) / step) * step;
  return Math.min(MAX_SERVINGS, Math.max(step, next));
}

function plural(n: number, one: string, many: string): string {
  return `${formatAmount(n)} ${n === 1 ? one : many}`;
}

/** "2 pieces", "1.5 bowls", "1 cup", "1 serving". */
export function portionLabel(food: FoodInfo, servings: number): string {
  const p = food.portion;
  if (p.kind === 'piece') return plural(servings, 'piece', 'pieces');
  if (p.kind === 'vessel') {
    const cup = food.unit === 'ml' && /cup|tumbler|glass|kulhad/i.test(p.vessel ?? '');
    return cup ? plural(servings, 'cup', 'cups') : plural(servings, 'bowl', 'bowls');
  }
  return plural(servings, 'serving', 'servings');
}

/** "≈ 70 g", "≈ 150 ml". */
export function quantityLabel(food: FoodInfo, servings: number): string {
  return `≈ ${Math.round(quantityOf(food, servings))} ${food.unit}`;
}

/** 1, 1.5, 12: no trailing zeros. */
export function formatAmount(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

/** Rounded for display: kcal and mg whole, grams to one decimal under 10. */
export function formatNutrient(key: NutrientKey, value: number): string {
  if (key === 'calories' || key === 'sodium' || value >= 10) return String(Math.round(value));
  return value.toFixed(1).replace(/\.0$/, '');
}

/**
 * Turns detector boxes into plate lines: one line per food, with one piece (or portion) per box.
 * Three idli boxes become "Idli, 3 pieces"; two sambar bowls become "Sambar, 2 bowls".
 */
export function groupDetections(detections: FoodDetection[], foods: FoodInfo[]): PlateItem[] {
  const byFood = new Map<number, PlateItem>();
  detections.forEach((d, i) => {
    if (!foods[d.classId]) return;
    const existing = byFood.get(d.classId);
    if (existing) {
      existing.servings = Math.min(MAX_SERVINGS, existing.servings + 1);
      existing.confidence = Math.max(existing.confidence ?? 0, d.score);
      existing.detections.push(i);
      for (const a of d.alts) if (a.classId !== d.classId && !existing.alts.includes(a.classId)) existing.alts.push(a.classId);
    } else {
      byFood.set(d.classId, {
        key: `det-${d.classId}`,
        foodId: d.classId,
        servings: 1,
        confidence: d.score,
        detections: [i],
        alts: d.alts.map((a) => a.classId).filter((id) => id !== d.classId && !!foods[id]),
      });
    }
  });
  const items = [...byFood.values()];
  for (const item of items) item.alts = item.alts.slice(0, 3);
  return items.sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
}

/** Foods whose name contains every word of `query` (case-insensitive), alphabetical. */
export function searchFoods(foods: FoodInfo[], query: string): FoodInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return foods
    .filter((f) => words.every((w) => f.name.toLowerCase().includes(w)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The plate's share of a 2000 kcal day, 0..1+ (shown as a rough guide only). */
export const REFERENCE_DAILY_KCAL = 2000;

// ---- meal log (public.meal_logs; guests keep theirs on the device) ----

export type MealType = 'breakfast' | 'lunch' | 'snack' | 'dinner';
export const MEAL_TYPES: MealType[] = ['breakfast', 'lunch', 'snack', 'dinner'];
export const MEAL_LABELS: Record<MealType, string> = { breakfast: 'Breakfast', lunch: 'Lunch', snack: 'Snack', dinner: 'Dinner' };

/** Breakfast 5-10, lunch 11-15, snack 16-18 and overnight, dinner 19-23 (local hour). */
export function mealForHour(hour: number): MealType {
  if (hour >= 5 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 19 && hour < 24) return 'dinner';
  return 'snack';
}

export interface MealItem {
  food_id: number;
  name: string;
  servings: number;
  quantity: number;
  unit: 'g' | 'ml';
  calories: number;
}

export interface MealEntry extends Nutrients {
  id: string;
  log_date: string;
  meal: MealType;
  source: 'scan' | 'manual';
  items: MealItem[];
  created_at: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The saved form of a plate: one item per line, totals rounded to 0.1. Null for an empty plate. */
export function buildMeal(
  items: PlateItem[],
  foods: FoodInfo[],
  meal: MealType,
  logDate: string,
  createdAt: string,
): Omit<MealEntry, 'id'> | null {
  const lines: MealItem[] = [];
  for (const item of items.slice(0, 30)) {
    const food = foods[item.foodId];
    if (!food || item.servings <= 0) continue;
    lines.push({
      food_id: food.id,
      name: food.name,
      servings: item.servings,
      quantity: round1(quantityOf(food, item.servings)),
      unit: food.unit,
      calories: round1(nutrientsFor(food, item.servings).calories),
    });
  }
  if (!lines.length) return null;
  const totals = plateTotals(items, foods);
  const rounded = emptyNutrients();
  for (const k of NUTRIENT_KEYS) rounded[k] = round1(totals[k]);
  return {
    ...rounded,
    log_date: logDate,
    meal,
    source: items.some((i) => i.confidence != null) ? 'scan' : 'manual',
    items: lines,
    created_at: createdAt,
  };
}

/** Everything eaten in these meals. */
export function mealTotals(meals: Nutrients[]): Nutrients {
  let total = emptyNutrients();
  for (const m of meals) {
    const n = emptyNutrients();
    for (const k of NUTRIENT_KEYS) n[k] = Number(m[k]) || 0;
    total = addNutrients(total, n);
  }
  return total;
}

/** Local calendar day as YYYY-MM-DD (same as gamification.toDateKey). */
export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Guest meals kept on the device: the last `days` days, newest first. */
export function pruneMeals<T extends { log_date: string; created_at: string }>(meals: T[], today: string, days = 30): T[] {
  const [y, m, d] = today.split('-').map(Number);
  const cutoff = localDateKey(new Date(y, m - 1, d - (days - 1)));
  return meals
    .filter((x) => x.log_date >= cutoff)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}
