// 呼び名の読み直し(PaddleOCR PP-OCRv5 mobile の文字認識モデルを onnxruntime-web で実行。端末内で完結)。
// 漢字の呼び名(「飴」「筋」など)は Tesseract では読めないため。約31MBあるので、最初に読み取るときに読み込む。
const BASE = new URL("../vendor/paddle/", import.meta.url).href;
const HEIGHT = 48; // モデルの入力の高さ
// 切り出しの余白(文字の高さに対する比)。余白しだいで結果が変わるので、全部読んで一番自信の高いものを採る
const PAD_X = [0.05, 0.15, 0.3, 0.5];
const PAD_Y = [0.02, 0.15, 0.3, 0.45];
const MIN_CONF = 0.5; // 一番自信の低い1文字がこれ未満なら採用しない

let loading = null;

function loadScript(src) {
  return new Promise((res, rej) => {
    if (window.ort) return res();
    const s = document.createElement("script");
    s.src = src;
    s.onload = res;
    s.onerror = () => rej(new Error("読み込めませんでした"));
    document.head.append(s);
  });
}

// inference.yml の character_dict(1行1文字)。0番は空白(CTC)、最後は半角スペース
function parseDict(yml) {
  const lines = yml.split(/\r?\n/);
  const dict = [""];
  for (let i = lines.findIndex((l) => l.trim() === "character_dict:") + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s*- (.*)$/s);
    if (!m) break;
    let v = m[1];
    if (v.length >= 2 && v[0] === "'" && v.at(-1) === "'") v = v.slice(1, -1).replace(/''/g, "'");
    else if (v.length >= 2 && v[0] === '"' && v.at(-1) === '"') v = JSON.parse(v);
    dict.push(v);
  }
  dict.push(" ");
  return dict;
}

function load() {
  loading ??= (async () => {
    await loadScript(BASE + "ort.wasm.min.js");
    window.ort.env.wasm.wasmPaths = BASE;
    window.ort.env.wasm.numThreads = 1; // 複数スレッドは配信側の追加設定が必要なので使わない
    window.ort.env.wasm.proxy = true; // 別スレッドで実行し、読み取り中も画面(読み込み表示)が止まらないようにする
    const [session, yml] = await Promise.all([
      window.ort.InferenceSession.create(BASE + "inference.onnx"),
      fetch(BASE + "inference.yml").then((r) => { if (!r.ok) throw new Error("文字一覧がありません"); return r.text(); }),
    ]);
    return { session, dict: parseDict(yml) };
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

async function recognize({ session, dict }, canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext("2d").getImageData(0, 0, w, h).data;
  const input = new Float32Array(3 * h * w);
  for (let i = 0; i < w * h; i++)
    for (let c = 0; c < 3; c++) input[c * w * h + i] = d[i * 4 + 2 - c] / 127.5 - 1; // BGR
  const out = (await session.run({ [session.inputNames[0]]: new window.ort.Tensor("float32", input, [1, 3, h, w]) }))[session.outputNames[0]];
  const [, steps, classes] = out.dims;
  let prev = 0, text = "", min = 1;
  for (let s = 0; s < steps; s++) {
    let best = 0, conf = out.data[s * classes];
    for (let j = 1; j < classes; j++) if (out.data[s * classes + j] > conf) { conf = out.data[s * classes + j]; best = j; }
    if (best && best !== prev) { text += dict[best] ?? ""; min = Math.min(min, conf); }
    prev = best;
  }
  return { text, conf: text ? min : 0 };
}

/**
 * box: 名前の文字の範囲 { left, right, top, height }(画像の画素)。
 * 返り値: 読めた名前。自信がなければ ""
 */
export async function readNameBox(file, box) {
  const model = await load();
  const img = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  let best = { text: "", conf: 0 };
  try {
    for (const px of PAD_X) for (const py of PAD_Y) {
      const x = box.left - box.height * px, width = box.right - box.left + box.height * px * 2;
      const y = box.top - box.height * py, height = box.height * (1 + py * 2);
      canvas.width = Math.ceil(width * HEIGHT / height);
      canvas.height = HEIGHT;
      const g = canvas.getContext("2d", { willReadFrequently: true });
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, HEIGHT);
      g.imageSmoothingQuality = "high";
      g.drawImage(img, x, y, width, height, 0, 0, canvas.width, HEIGHT);
      const r = await recognize(model, canvas);
      if (r.conf > best.conf) best = r;
    }
  } finally {
    img.close();
  }
  return best.conf >= MIN_CONF ? best.text : "";
}
