// The food detector's pre- and post-processing, as plain JavaScript source that runs inside the food scan
// WebView (foodScannerHtml.ts). Kept as a string because Hermes cannot turn functions back into source.
// nutritionLogic.test.mjs evaluates this same string in Node, so the shipped code is the tested code.
//
// Model: YOLOv8s, 98 food classes (scripts/food_model/export_food_model.py). Input `images` [1,3,640,640]
// RGB 0..1, letterboxed with grey 114. Output `output0` [1, 4 + 98, 8400]: cx, cy, w, h (input pixels) and
// one score per class for each of the 8400 anchors. No NMS inside the model.

export const FOOD_ENGINE_JS = String.raw`
var FOOD_INPUT = 640;

/** Fit w x h inside the square input: scale, and the left/top padding. */
function foodLetterboxMeta(w, h) {
  var r = Math.min(FOOD_INPUT / w, FOOD_INPUT / h);
  var nw = Math.round(w * r), nh = Math.round(h * r);
  return { r: r, nw: nw, nh: nh, px: Math.floor((FOOD_INPUT - nw) / 2), py: Math.floor((FOOD_INPUT - nh) / 2), w: w, h: h };
}

/** RGBA pixels of the 640x640 letterboxed canvas -> CHW float32, 0..1. */
function foodTensorFromRGBA(rgba, size) {
  var plane = size * size;
  var data = new Float32Array(3 * plane);
  for (var i = 0; i < plane; i++) {
    data[i] = rgba[i * 4] / 255;
    data[plane + i] = rgba[i * 4 + 1] / 255;
    data[2 * plane + i] = rgba[i * 4 + 2] / 255;
  }
  return data;
}

function foodIou(a, b) {
  var x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  var x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
  var inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  var union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * output: Float32Array of [4 + numClasses, numAnchors] (row-major). meta: from foodLetterboxMeta.
 * Returns boxes in the original photo's pixels, best first, after class-agnostic NMS: one food per spot,
 * so look-alike classes (Dosa / Neer Dosa) are not counted twice. Each box keeps its top classes as alts.
 */
function foodDecode(output, numClasses, numAnchors, meta, opts) {
  opts = opts || {};
  var conf = opts.conf != null ? opts.conf : 0.25;
  var iouThreshold = opts.iou != null ? opts.iou : 0.5;
  var maxDet = opts.maxDet != null ? opts.maxDet : 30;
  var altCount = opts.alts != null ? opts.alts : 4;
  var altMin = opts.altMin != null ? opts.altMin : 0.05;
  var cands = [];
  for (var a = 0; a < numAnchors; a++) {
    var best = -1, bestScore = 0;
    for (var c = 0; c < numClasses; c++) {
      var s = output[(4 + c) * numAnchors + a];
      if (s > bestScore) { bestScore = s; best = c; }
    }
    if (bestScore < conf) continue;
    var cx = output[a], cy = output[numAnchors + a], bw = output[2 * numAnchors + a], bh = output[3 * numAnchors + a];
    var x1 = (cx - bw / 2 - meta.px) / meta.r, y1 = (cy - bh / 2 - meta.py) / meta.r;
    var x2 = (cx + bw / 2 - meta.px) / meta.r, y2 = (cy + bh / 2 - meta.py) / meta.r;
    x1 = Math.max(0, Math.min(meta.w, x1)); x2 = Math.max(0, Math.min(meta.w, x2));
    y1 = Math.max(0, Math.min(meta.h, y1)); y2 = Math.max(0, Math.min(meta.h, y2));
    if (x2 - x1 < 1 || y2 - y1 < 1) continue;
    cands.push({ anchor: a, classId: best, score: bestScore, box: [x1, y1, x2, y2] });
  }
  cands.sort(function (p, q) { return q.score - p.score; });
  var kept = [];
  for (var i = 0; i < cands.length && kept.length < maxDet; i++) {
    var overlaps = false;
    for (var k = 0; k < kept.length; k++) {
      if (foodIou(kept[k].box, cands[i].box) > iouThreshold) { overlaps = true; break; }
    }
    if (!overlaps) kept.push(cands[i]);
  }
  return kept.map(function (d) {
    var scores = [];
    for (var c = 0; c < numClasses; c++) {
      var s = output[(4 + c) * numAnchors + d.anchor];
      if (s >= altMin || c === d.classId) scores.push({ classId: c, score: s });
    }
    scores.sort(function (p, q) { return q.score - p.score; });
    return {
      classId: d.classId,
      score: d.score,
      box: d.box.map(function (v) { return Math.round(v * 10) / 10; }),
      alts: scores.slice(0, altCount).map(function (x) { return { classId: x.classId, score: Math.round(x.score * 1000) / 1000 }; })
    };
  });
}
`;
