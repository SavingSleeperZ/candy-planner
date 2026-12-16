# vendor/ (外部ライブラリの同梱)
- tesseract/ : OCR(文字認識)。すべて Apache-2.0。配布元のハッシュと一致を確認済み(2026-12-16)
  - tesseract.js 7.0.0 (npm) / tesseract.js-core 6.1.2 (npm、WASM本体は *-lstm.wasm.js の2つだけ同梱)
  - lang/jpn.traineddata : tesseract-ocr/tessdata_fast (GitHub)
- paddle/ : 呼び名の読み直し(漢字用)。配布元のハッシュと一致を確認済み(2026-12-16)
  - inference.onnx / inference.yml : PaddlePaddle/PP-OCRv5_mobile_rec_onnx (Hugging Face)。Apache-2.0
  - ort.wasm.min.js / ort-wasm-simd-threaded.{mjs,wasm} : onnxruntime-web 1.31.1 (npm)。MIT
