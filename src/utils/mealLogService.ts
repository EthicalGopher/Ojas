// Meal log for the food scan: public.meal_logs for accounts, AsyncStorage for guests (last 30 days).
// The pure parts (building a meal from a plate, totals, pruning) are in features/nutrition/nutritionLogic.ts.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import { NUTRIENT_KEYS, localDateKey, pruneMeals, type MealEntry } from '../features/nutrition/nutritionLogic';

const GUEST_KEY = 'ojas_guest_meals_v1';
const COLUMNS = 'id, log_date, meal, source, items, calories, protein, carbohydrates, total_fat, dietary_fibre, sugar, sodium, created_at';

const isAccount = (userId: string | null | undefined): userId is string => !!userId && !userId.startsWith('guest');

async function readGuest(): Promise<MealEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(GUEST_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeGuest(list: MealEntry[]): Promise<void> {
  await AsyncStorage.setItem(GUEST_KEY, JSON.stringify(pruneMeals(list, localDateKey(new Date()))));
}

/** Postgres NUMERIC arrives as a string; the app wants numbers. */
function fromRow(row: any): MealEntry {
  const entry = { ...row, id: String(row.id), items: Array.isArray(row.items) ? row.items : [] } as MealEntry;
  for (const k of NUTRIENT_KEYS) (entry as any)[k] = Number(row[k]) || 0;
  return entry;
}

/** Saves a meal. Returns the stored entry, or an error message. */
export async function saveMeal(
  userId: string | null | undefined,
  meal: Omit<MealEntry, 'id'>,
): Promise<{ entry?: MealEntry; error?: string }> {
  if (!isAccount(userId)) {
    try {
      const entry: MealEntry = { ...meal, id: `local-${Date.now()}` };
      await writeGuest([entry, ...(await readGuest())]);
      return { entry };
    } catch (e: any) {
      return { error: e?.message || 'Could not save the meal on this device' };
    }
  }
  try {
    const { created_at: _ignored, ...row } = meal;
    const { data, error } = await supabase.from('meal_logs').insert({ ...row, user_id: userId }).select(COLUMNS).single();
    if (error) return { error: error.message };
    return { entry: fromRow(data) };
  } catch (e: any) {
    return { error: e?.message || 'Could not save the meal' };
  }
}

/** Meals logged on one local day (YYYY-MM-DD), newest first. */
export async function fetchMealsForDay(userId: string | null | undefined, logDate: string): Promise<{ meals: MealEntry[]; error?: string }> {
  if (!isAccount(userId)) {
    return { meals: (await readGuest()).filter((m) => m.log_date === logDate) };
  }
  try {
    const { data, error } = await supabase
      .from('meal_logs')
      .select(COLUMNS)
      .eq('user_id', userId)
      .eq('log_date', logDate)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) return { meals: [], error: error.message };
    return { meals: (data ?? []).map(fromRow) };
  } catch (e: any) {
    return { meals: [], error: e?.message || 'Could not load meals' };
  }
}

export async function deleteMeal(userId: string | null | undefined, id: string): Promise<{ error?: string }> {
  if (!isAccount(userId)) {
    try {
      await writeGuest((await readGuest()).filter((m) => m.id !== id));
      return {};
    } catch (e: any) {
      return { error: e?.message || 'Could not delete the meal' };
    }
  }
  try {
    const { error } = await supabase.from('meal_logs').delete().eq('id', Number(id)).eq('user_id', userId);
    return error ? { error: error.message } : {};
  } catch (e: any) {
    return { error: e?.message || 'Could not delete the meal' };
  }
}
