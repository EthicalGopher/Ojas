// Run with: node src/features/nutrition/nutritionLogic.test.mjs   (Node >= 22.18)
// Covers the plate maths, the food table, and the detector decode that ships inside the WebView.
import assert from 'node:assert/strict';
import {
  NUTRIENT_KEYS,
  groupDetections,
  nutrientsFor,
  plateTotals,
  portionLabel,
  quantityLabel,
  searchFoods,
  stepServings,
  formatNutrient,
  mealForHour,
  buildMeal,
  mealTotals,
  pruneMeals,
  localDateKey,
} from './nutritionLogic.ts';
import { FOODS } from './foodData.generated.ts';
import { FOOD_ENGINE_JS } from './foodEngineSource.ts';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (e) {
    console.error('FAIL', name);
    throw e;
  }
}
const byName = (name) => FOODS.find((f) => f.name === name);
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('food table: 98 classes in detector order, every food complete', () => {
  assert.equal(FOODS.length, 98);
  FOODS.forEach((f, i) => {
    assert.equal(f.id, i);
    for (const k of NUTRIENT_KEYS) assert.ok(Number.isFinite(f.per100[k]) && f.per100[k] >= 0, `${f.name} ${k}`);
    assert.ok(f.portion.amount > 0, f.name);
    assert.ok(['piece', 'vessel', 'serving'].includes(f.portion.kind), f.name);
  });
  assert.equal(FOODS[0].name, 'Adai');
  assert.equal(FOODS[37].name, 'Idli');
  assert.equal(FOODS[97].name, 'Yogurt');
});

test('portions follow the source: idli is a 40 g piece, rice a 150 g serving, chai a cup in ml', () => {
  assert.deepEqual([byName('Idli').portion.kind, byName('Idli').portion.amount], ['piece', 40]);
  assert.deepEqual([byName('Rice').portion.kind, byName('Rice').portion.amount], ['serving', 150]);
  const chai = byName('Chai');
  assert.equal(chai.unit, 'ml');
  assert.equal(chai.portion.kind, 'vessel');
  assert.equal(portionLabel(chai, 1), '1 cup');
  assert.equal(portionLabel(byName('Sambar'), 2), '2 bowls');
});

test('nutrients scale with quantity: 3 idli = 120 g = 162 kcal', () => {
  const idli = byName('Idli');
  const n = nutrientsFor(idli, 3);
  close(n.calories, 135 * 1.2);
  close(n.protein, 4.3 * 1.2);
  assert.equal(quantityLabel(idli, 3), '≈ 120 g');
  assert.equal(portionLabel(idli, 3), '3 pieces');
  assert.equal(portionLabel(idli, 1), '1 piece');
});

test('plate totals add every line', () => {
  const idli = byName('Idli'), sambar = byName('Sambar');
  const t = plateTotals(
    [
      { key: 'a', foodId: idli.id, servings: 2, detections: [], alts: [] },
      { key: 'b', foodId: sambar.id, servings: 1, detections: [], alts: [] },
    ],
    FOODS,
  );
  close(t.calories, nutrientsFor(idli, 2).calories + nutrientsFor(sambar, 1).calories);
});

test('steppers: whole pieces, half portions, never below one step or above 20', () => {
  const idli = byName('Idli'), rice = byName('Rice');
  assert.equal(stepServings(idli, 1, 1), 2);
  assert.equal(stepServings(idli, 1, -1), 1);
  assert.equal(stepServings(rice, 1, 1), 1.5);
  assert.equal(stepServings(rice, 0.5, -1), 0.5);
  assert.equal(stepServings(rice, 20, 1), 20);
  assert.equal(portionLabel(rice, 1.5), '1.5 servings');
});

test('grouping: one line per food, one piece per box, best first, alternatives kept', () => {
  const idli = byName('Idli').id, rava = byName('Rava Idli').id, sambar = byName('Sambar').id;
  const dets = [
    { classId: idli, score: 0.9, box: [0, 0, 10, 10], alts: [{ classId: idli, score: 0.9 }, { classId: rava, score: 0.2 }] },
    { classId: sambar, score: 0.7, box: [20, 0, 30, 10], alts: [{ classId: sambar, score: 0.7 }] },
    { classId: idli, score: 0.8, box: [40, 0, 50, 10], alts: [{ classId: idli, score: 0.8 }] },
    { classId: idli, score: 0.6, box: [60, 0, 70, 10], alts: [{ classId: idli, score: 0.6 }] },
  ];
  const items = groupDetections(dets, FOODS);
  assert.equal(items.length, 2);
  assert.equal(items[0].foodId, idli);
  assert.equal(items[0].servings, 3);
  assert.equal(items[0].confidence, 0.9);
  assert.deepEqual(items[0].detections, [0, 2, 3]);
  assert.deepEqual(items[0].alts, [rava]);
  assert.equal(items[1].foodId, sambar);
  assert.equal(items[1].servings, 1);
});

test('search matches every word, any case', () => {
  assert.deepEqual(searchFoods(FOODS, 'paneer').map((f) => f.name), ['Paneer Bhurji', 'Paneer Butter Masala', 'Paneer Curry', 'Paneer Cutlet']);
  assert.deepEqual(searchFoods(FOODS, 'DAL khich').map((f) => f.name), ['Dal Khichdi', 'Moong Dal Khichdi']);
  assert.equal(searchFoods(FOODS, '').length, 98);
});

test('display rounding', () => {
  assert.equal(formatNutrient('calories', 161.6), '162');
  assert.equal(formatNutrient('protein', 5.16), '5.2');
  assert.equal(formatNutrient('protein', 4.0), '4');
  assert.equal(formatNutrient('sodium', 227.9), '228');
});

// ---- meal log ----
test('meal type follows the clock', () => {
  assert.deepEqual([4, 5, 10, 11, 15, 16, 18, 19, 23, 0].map(mealForHour), [
    'snack', 'breakfast', 'breakfast', 'lunch', 'lunch', 'snack', 'snack', 'dinner', 'dinner', 'snack',
  ]);
});

test('buildMeal: one line per item, rounded totals, source from how it was added', () => {
  const idli = byName('Idli'), sambar = byName('Sambar');
  const plate = [
    { key: 'a', foodId: idli.id, servings: 3, confidence: 0.9, detections: [0], alts: [] },
    { key: 'b', foodId: sambar.id, servings: 1, detections: [], alts: [] },
  ];
  const meal = buildMeal(plate, FOODS, 'breakfast', '2026-11-29', '2026-11-29T03:00:00.000Z');
  assert.equal(meal.meal, 'breakfast');
  assert.equal(meal.log_date, '2026-11-29');
  assert.equal(meal.source, 'scan');
  assert.deepEqual(meal.items[0], { food_id: idli.id, name: 'Idli', servings: 3, quantity: 120, unit: 'g', calories: 162 });
  assert.equal(meal.items[1].name, 'Sambar');
  close(meal.calories, Math.round((162 + nutrientsFor(sambar, 1).calories) * 10) / 10);
  assert.equal(buildMeal([plate[1]], FOODS, 'lunch', '2026-11-29', 'x').source, 'manual');
  assert.equal(buildMeal([], FOODS, 'lunch', '2026-11-29', 'x'), null);
});

test('mealTotals adds saved meals, including numbers that arrive as strings', () => {
  const t = mealTotals([
    { calories: 100, protein: 5, carbohydrates: 10, total_fat: 2, dietary_fibre: 1, sugar: 1, sodium: 50 },
    { calories: '250.5', protein: '7.5', carbohydrates: 0, total_fat: 0, dietary_fibre: 0, sugar: 0, sodium: 0 },
  ]);
  close(t.calories, 350.5);
  close(t.protein, 12.5);
});

test('guest meals keep the last 30 days, newest first', () => {
  const kept = pruneMeals(
    [
      { id: 'old', log_date: '2026-10-30', created_at: '2026-10-30T08:00:00Z' },
      { id: 'edge', log_date: '2026-10-31', created_at: '2026-10-31T08:00:00Z' },
      { id: 'new', log_date: '2026-11-29', created_at: '2026-11-29T08:00:00Z' },
    ],
    '2026-11-29',
  );
  assert.deepEqual(kept.map((m) => m.id), ['new', 'edge']);
  assert.equal(localDateKey(new Date(2026, 0, 5)), '2026-01-05');
});

// ---- the WebView engine (evaluated exactly as shipped) ----
const E = new Function(`${FOOD_ENGINE_JS}; return { foodLetterboxMeta, foodTensorFromRGBA, foodDecode, foodIou, FOOD_INPUT };`)();

test('letterbox: a 1280x720 photo fills the width and is centred vertically', () => {
  const m = E.foodLetterboxMeta(1280, 720);
  assert.equal(m.r, 0.5);
  assert.deepEqual([m.nw, m.nh, m.px, m.py], [640, 360, 0, 140]);
});

test('tensor: RGBA -> planar RGB 0..1', () => {
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 51, 102, 153, 255]);
  const t = E.foodTensorFromRGBA(rgba, 2);
  assert.deepEqual(Array.from(t).map((v) => Math.round(v * 100) / 100), [1, 0, 0, 0.2, 0, 1, 0, 0.4, 0, 0, 1, 0.6]);
});

/** Fake model output [4 + nc, anchors] with given anchors set. */
function fakeOutput(nc, anchors, set) {
  const out = new Float32Array((4 + nc) * anchors);
  for (const { a, cx, cy, w, h, scores } of set) {
    out[a] = cx; out[anchors + a] = cy; out[2 * anchors + a] = w; out[3 * anchors + a] = h;
    for (const [c, s] of Object.entries(scores)) out[(4 + Number(c)) * anchors + a] = s;
  }
  return out;
}

test('decode: maps boxes back to photo pixels, drops low scores, class-agnostic NMS, keeps alternatives', () => {
  const meta = E.foodLetterboxMeta(1280, 720); // r 0.5, py 140
  const out = fakeOutput(5, 6, [
    { a: 0, cx: 320, cy: 320, w: 100, h: 100, scores: { 2: 0.9, 3: 0.3 } },
    { a: 1, cx: 322, cy: 318, w: 100, h: 100, scores: { 3: 0.8 } }, // same spot, other class: suppressed
    { a: 2, cx: 100, cy: 200, w: 40, h: 60, scores: { 1: 0.6 } },
    { a: 3, cx: 500, cy: 500, w: 50, h: 50, scores: { 4: 0.1 } }, // below 0.25
  ]);
  const d = E.foodDecode(out, 5, 6, meta);
  assert.equal(d.length, 2);
  assert.equal(d[0].classId, 2);
  close(d[0].score, 0.9, 1e-6);
  assert.deepEqual(d[0].box, [540, 260, 740, 460]);
  assert.deepEqual(d[0].alts.map((x) => x.classId), [2, 3]);
  assert.equal(d[1].classId, 1);
  assert.deepEqual(d[1].box, [160, 60, 240, 180]);
});

test('decode: boxes are clamped to the photo and empty ones dropped', () => {
  const meta = E.foodLetterboxMeta(640, 640);
  const out = fakeOutput(2, 2, [
    { a: 0, cx: 630, cy: 10, w: 100, h: 100, scores: { 0: 0.9 } },
    { a: 1, cx: -50, cy: -50, w: 20, h: 20, scores: { 1: 0.9 } },
  ]);
  const d = E.foodDecode(out, 2, 2, meta);
  assert.equal(d.length, 1);
  assert.deepEqual(d[0].box, [580, 0, 640, 60]);
});

console.log(`nutritionLogic: ${passed} tests passed`);
