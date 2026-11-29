#!/usr/bin/env python3
"""Exports the food detector (YOLOv8s, 98 classes) to the ONNX the app runs on-device.

Usage: python3 scripts/food_model/export_food_model.py <roboflow_food_recognition dir>
Needs: ultralytics, onnx.

  models/best.pt -> ONNX (640x640, opset 17, no NMS; output `output0` [1, 102, 8400] = cx, cy, w, h + 98 scores)
  -> every Conv weight stored as fp16 and Cast back to float32 when the model loads, so the maths stays float32
  -> android/app/src/main/assets/web/food/food_detector.onnx (~23 MB instead of 45 MB)

Why fp16 storage and not int8: checked in onnxruntime-web 1.22 with the app's own decode (foodEngineSource.ts) on
40 held-out labelled validation images (conf 0.25, IoU 0.5):
  float32 model           45 MB  precision 0.688  recall 0.825
  fp16 weights (shipped)  23 MB  precision 0.688  recall 0.825  (same top class on every image)
  int8 weights only       12 MB  precision 0.638  recall 0.750
  int8 QDQ, head float    18 MB  precision 0.644  recall 0.725
"""
import shutil
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

REPO = Path(__file__).resolve().parents[2]
OUT_DIR = REPO / "android/app/src/main/assets/web/food"
SIZE = 640


def fp16_weights(model: onnx.ModelProto) -> onnx.ModelProto:
    """Conv weights -> fp16 initializers, each followed by a Cast to float32 (inputs/outputs stay float32)."""
    g = model.graph
    inits = {i.name: i for i in g.initializer}
    nodes, done = [], set()
    for node in g.node:
        w_name = node.input[1] if node.op_type == "Conv" and len(node.input) > 1 else None
        if w_name in inits and w_name not in done:
            w = numpy_helper.to_array(inits[w_name]).astype(np.float32)
            g.initializer.remove(inits[w_name])
            g.initializer.append(numpy_helper.from_array(w.astype(np.float16), w_name + "_fp16"))
            nodes.append(helper.make_node("Cast", [w_name + "_fp16"], [w_name], name=w_name + "_cast", to=TensorProto.FLOAT))
            done.add(w_name)
        nodes.append(node)
    del g.node[:]
    g.node.extend(nodes)
    onnx.checker.check_model(model)
    return model


def main() -> None:
    src = Path(sys.argv[1]).resolve()
    from ultralytics import YOLO

    fp32 = Path(YOLO(str(src / "models/best.pt")).export(format="onnx", imgsz=SIZE, opset=17, simplify=True, dynamic=False, nms=False))
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUT_DIR / "food_detector.onnx"
    onnx.save(fp16_weights(onnx.load(str(fp32))), str(out))
    print(f"wrote {out.relative_to(REPO)} ({out.stat().st_size / 1e6:.1f} MB)")

    # onnxruntime-web: the same build the Tree Pose pack ships (1.22.0), so the food scan works without that pack.
    ort_src = REPO / "android/tree_pose/src/main/assets/web/tree_pose"
    for name in ("ort.wasm.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"):
        shutil.copy2(ort_src / name, OUT_DIR / name)
    print("copied onnxruntime-web 1.22.0 next to it")


if __name__ == "__main__":
    main()
