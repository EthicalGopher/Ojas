// The food scan's hidden WebView page: loads onnxruntime-web and the food detector from the app's own
// assets (LocalAssetServer, web/food/), then detects food in photos sent from React Native.
//
// RN -> page:  window.__foodDetect(id, dataUrl)
// page -> RN:  {type:'ready'} | {type:'result', id, image, width, height, detections, ms} | {type:'error', stage, id?, message}
//
// The page re-encodes the photo (EXIF rotation applied, long side <= 1280 px) and runs the detector on that
// copy, so the boxes it returns line up with the `image` it sends back for display.

import { FOOD_ENGINE_JS } from './foodEngineSource';

export const FOOD_ASSET_BASE = 'http://127.0.0.1:8888/food/';
const DISPLAY_MAX = 1280;

export const FOOD_SCANNER_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:transparent">
<script>
var BASE = ${JSON.stringify(FOOD_ASSET_BASE)};
var DISPLAY_MAX = ${DISPLAY_MAX};
${FOOD_ENGINE_JS}

var session = null;
function post(m) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
function errText(e) { return String((e && e.message) || e); }

function loadScript(src) {
  return new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = function () { reject(new Error('failed to load ' + src)); };
    document.head.appendChild(s);
  });
}

async function init() {
  try {
    if (typeof ort === 'undefined') await loadScript(BASE + 'ort.wasm.min.js');
    ort.env.wasm.wasmPaths = BASE;
    ort.env.wasm.numThreads = 1;
    session = await Promise.race([
      ort.InferenceSession.create(BASE + 'food_detector.onnx', { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }),
      new Promise(function (_, reject) { setTimeout(function () { reject(new Error('model load timeout')); }, 60000); })
    ]);
    post({ type: 'ready' });
  } catch (e) {
    post({ type: 'error', stage: 'load', message: errText(e) });
  }
}
var loading = init();

window.__foodDetect = async function (id, dataUrl) {
  try {
    await loading;
    if (!session) throw new Error('food model not loaded');
    var img = new Image();
    img.src = dataUrl;
    await img.decode();
    var s = Math.min(1, DISPLAY_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    var w = Math.max(1, Math.round(img.naturalWidth * s)), h = Math.max(1, Math.round(img.naturalHeight * s));
    var disp = document.createElement('canvas');
    disp.width = w; disp.height = h;
    var dc = disp.getContext('2d');
    dc.imageSmoothingQuality = 'high';
    dc.drawImage(img, 0, 0, w, h);

    var meta = foodLetterboxMeta(w, h);
    var lb = document.createElement('canvas');
    lb.width = FOOD_INPUT; lb.height = FOOD_INPUT;
    var lc = lb.getContext('2d', { willReadFrequently: true });
    lc.fillStyle = 'rgb(114,114,114)';
    lc.fillRect(0, 0, FOOD_INPUT, FOOD_INPUT);
    lc.imageSmoothingQuality = 'high';
    lc.drawImage(disp, meta.px, meta.py, meta.nw, meta.nh);
    var rgba = lc.getImageData(0, 0, FOOD_INPUT, FOOD_INPUT).data;

    var t0 = Date.now();
    var feeds = {};
    feeds[session.inputNames[0]] = new ort.Tensor('float32', foodTensorFromRGBA(rgba, FOOD_INPUT), [1, 3, FOOD_INPUT, FOOD_INPUT]);
    var out = (await session.run(feeds))[session.outputNames[0]];
    var detections = foodDecode(out.data, out.dims[1] - 4, out.dims[2], meta);
    post({ type: 'result', id: id, image: disp.toDataURL('image/jpeg', 0.85), width: w, height: h, detections: detections, ms: Date.now() - t0 });
  } catch (e) {
    post({ type: 'error', stage: 'detect', id: id, message: errText(e) });
  }
};
</script>
</body></html>`;
