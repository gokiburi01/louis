# Palm Detection (OpenCV Zoo)

- Source: https://github.com/opencv/opencv_zoo/tree/main/models/palm_detection_mediapipe
- Model: `palm_detection_mediapipe_2023feb.onnx` (Apache-2.0)
- Original: MediaPipe Handpose palm detector, converted to ONNX by OpenCV Zoo.
- Reference: `mp_palmdet.py` (letterbox + RGB NHWC input, SSD anchors, sigmoid and NMS). `../palm-detector.js` is a browser-side implementation with ONNX Runtime Web; it does not execute the Python demo.
- Model license: `LICENSE-palm-detection.txt`.

モデル本体は Git LFS 管理のためこの ZIP には含まれていません。グーパー運動で公式の Git LFS 配信元から取得します。配信元への接続に失敗した場合、既存の MediaPipe Hands の強化版で動作を継続します。

確実にローカルからモデルを配信したい場合は、次の URL から実体（3,905,734 bytes）を取得し、このフォルダに `palm_detection_mediapipe_2023feb.onnx` として配置してください。Git LFS ポインタ（132 bytes）はモデルではありません。

https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/palm_detection_mediapipe/palm_detection_mediapipe_2023feb.onnx

SHA-256: `78ff51c38496b7fc8b8ebdb6cc8c1abb02fa6c38427c6848254cdaba57fcce7c`

ONNX Runtime Web 1.20.1 は CDN から読み込みます。カメラ映像はブラウザ内で推論され、サーバーに送信しません。
