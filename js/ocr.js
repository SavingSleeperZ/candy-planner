// スクリーンショットの文字認識(ブラウザ内で完結。画像は外部に送らない)。
// 対象: ポケスリの「レベルアップ」画面(名前・Lv・アメの所持数・ゆめのかけら)と、「ポケモン詳細」画面(名前・Lv・アメの所持数)。
// 文字認識は Tesseract.js(vendor/tesseract)。装飾フォントで誤読しやすいので、結果は必ず確認画面で直してもらう。
import { normalize } from "./search.js";
import { readNameBox } from "./nickocr.js";

// ---------- 文字認識エンジン ----------
const BASE = new URL("../vendor/tesseract/", import.meta.url).href;
let workerPromise = null;

// 今どの段階かを画面に知らせる(止まったときに、どこで止まったか分かるように)
let report = () => {};
const STAGES = {
  "loading tesseract core": "文字認識の部品を読み込み中",
  "initializing tesseract": "文字認識を準備中",
  "loading language traineddata": "日本語のデータを読み込み中",
  "initializing api": "日本語のデータを準備中",
  "recognizing text": "文字を読み取り中",
};
// いつまでも終わらないときは打ち切る
function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// WebAssembly SIMD が使えるか(使えない古い端末は非SIMD版を使う)
function hasSimd() {
  try {
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch {
    return false;
  }
}
function loadScript(src) {
  return new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement("script");
    s.src = src;
    s.onload = res;
    s.onerror = () => rej(new Error("OCRエンジンを読み込めませんでした"));
    document.head.append(s);
  });
}
function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript(BASE + "tesseract.min.js");
      return window.Tesseract.createWorker("jpn", 1, {
        workerPath: BASE + "worker.min.js",
        corePath: BASE + (hasSimd() ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js"),
        langPath: BASE + "lang/",
        gzip: false,
        logger: (m) => { if (STAGES[m.status]) report(STAGES[m.status] + (m.progress > 0 && m.progress < 1 ? ` ${Math.round(m.progress * 100)}%` : "")); },
      });
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

const LV_TOKEN = /L[vyV][.,:·]?\s*\d{1,2}[A-Za-z|]*/;

// レベルの数字は、画面全体の読み取りでは欠けたり化けたりする(Lv.21→Lv.2、Lv.14→Lv.1z)。
// 「Lv」の部分だけを切り出して大きさをそろえ、数字だけを読む設定で読み直す。
async function readLevel(worker, file, line) {
  const h = line.bbox.y1 - line.bbox.y0;
  const word = line.words?.find((w) => /^\W*L/i.test(w.text.normalize("NFKC")));
  const x = Math.max(0, (word?.bbox.x0 ?? line.bbox.x0) - h * 0.4);
  const y = Math.max(0, line.bbox.y0 - h * 0.35);
  const scale = 66 / (h * 1.7);
  const img = await createImageBitmap(file);
  const c = document.createElement("canvas");
  c.width = Math.round(h * 3.4 * scale);
  c.height = 66;
  c.getContext("2d").drawImage(img, x, y, h * 3.4, h * 1.7, 0, 0, c.width, c.height);
  img.close();
  try {
    await worker.setParameters({ tessedit_char_whitelist: "Lv.0123456789", tessedit_pageseg_mode: "7" });
    const r = await worker.recognize(c);
    const m = r.data.text.trim().match(/(\d{1,2})$/);
    const v = m ? Number(m[1]) : 0;
    return v >= 1 && v <= 70 ? v : null;
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: "", tessedit_pageseg_mode: "6" }); // tesseract.js の既定に戻す
  }
}

// Lv の右にある名前(呼び名)を切り出して読み直す。右端の鉛筆マークは、文字の間隔が空くので除く。
async function readName(worker, file, line) {
  const h = line.bbox.y1 - line.bbox.y0;
  const words = line.words ?? [];
  let i = words.findIndex((w) => /^\W*L/i.test(w.text.normalize("NFKC")));
  if (i < 0) return "";
  if (!/\d/.test(words[i].text)) i++; // 「LV.」と数字が別の単語になった場合
  const rest = words.slice(i + 1);
  let n = 1;
  while (n < rest.length && rest[n].bbox.x0 - rest[n - 1].bbox.x1 < h * 0.6) n++;
  if (!rest.length) return "";
  const right = Math.max(...rest.slice(0, n).map((w) => w.bbox.x1));
  const clean = (t) => t.replace(/\s+/g, "").replace(/^[<>〈〉《》〆|｜]+|[<>〈〉《》〆|｜]+$/g, ""); // 端の飾りの誤読を除く
  // まず漢字に強いほうで読む。使えない・自信がないときは Tesseract
  report("呼び名を読み取り中(初回はデータの読み込みあり)");
  const box = { left: rest[0].bbox.x0, right, top: line.bbox.y0, height: h };
  const better = await withTimeout(readNameBox(file, box), 60000, "呼び名の読み取りが終わりません").catch(() => "");
  if (clean(better)) return clean(better);
  const x0 = Math.max(0, rest[0].bbox.x0 - h * 0.15);
  const width = right + h * 0.15 - x0;
  const scale = 64 / (h * 1.3);
  const img = await createImageBitmap(file);
  const c = document.createElement("canvas");
  c.width = Math.round(width * scale) + 40;
  c.height = 104;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, x0, Math.max(0, line.bbox.y0 - h * 0.15), width, h * 1.3, 20, 20, width * scale, 64);
  img.close();
  try {
    await worker.setParameters({ tessedit_pageseg_mode: "7" });
    const r = await worker.recognize(c);
    return clean(r.data.text);
  } finally {
    await worker.setParameters({ tessedit_pageseg_mode: "6" });
  }
}

// ポケモン詳細画面の「進化」ボタンの有無。緑のボタンが2つ並べば「進化」と「レベルアップ」、中央に1つなら「レベルアップ」だけ。
// 位置は Lv の行を基準に、画面の幅との比で決まる。判定できなければ null。
async function readEvolveButton(file, line) {
  const img = await createImageBitmap(file);
  const w = img.width;
  const top = Math.round((line.bbox.y0 + line.bbox.y1) / 2 + w * 0.24);
  const height = Math.round(w * 0.11);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = height;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, top, w, height, 0, 0, w, height);
  img.close();
  const green = (ratio) => {
    const d = g.getImageData(Math.round(w * ratio), 0, 1, height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 130 && d[i + 1] > 160 && d[i + 2] < 180) n++;
    return n / height > 0.4;
  };
  if (!green(0.73)) return null; // ボタンの行が見つからない
  if (green(0.15)) return true;
  return green(0.3) ? false : null;
}

// 「タイプ」の丸の色(姿違いの区別に使う)。リボンの有無で横位置がずれるので、丸の上寄りの高さを左から探す。
async function readType(file, line) {
  const img = await createImageBitmap(file);
  const w = img.width;
  const y = Math.round((line.bbox.y0 + line.bbox.y1) / 2 - w * 0.709);
  if (y < 0) return (img.close(), null);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = 1;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, y, w, 1, 0, 0, w, 1);
  img.close();
  const d = g.getImageData(0, 0, w, 1).data;
  const vivid = (x) => Math.max(d[x * 4], d[x * 4 + 1], d[x * 4 + 2]) - Math.min(d[x * 4], d[x * 4 + 1], d[x * 4 + 2]) > 60;
  let start = -1;
  for (let x = Math.round(w * 0.38); x < w * 0.65; x++) {
    if (vivid(x)) { if (start < 0) start = x; continue; }
    if (start >= 0 && x - start >= w * 0.012) return typeOfColor(...d.slice(Math.floor((start + x) / 2) * 4).slice(0, 3));
    start = -1;
  }
  return null;
}
export function typeOfColor(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 60) return null;
  let hue = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
  hue = (hue * 60 + 360) % 360;
  if (hue < 40) return "fire";
  if (hue >= 175 && hue < 200) return "ice";
  if (hue >= 200 && hue < 240) return "water";
  if (hue >= 260 && hue < 295) return "poison";
  return null;
}
// タイプの色で姿が決まる系統
const FORM_TYPE = {
  "ロコン": "fire", "ロコン (アローラ)": "ice", "キュウコン": "fire", "キュウコン (アローラ)": "ice",
  "ウパー": "water", "ウパー (パルデア)": "poison", "ヌオー": "water", "ドオー": "poison",
};
/** name と同じ姿違いの組の中で、タイプに合う名前を返す(分からなければ name のまま) */
export function applyForm(name, type) {
  if (!name || !type || !FORM_TYPE[name] || FORM_TYPE[name] === type) return name;
  const base = (n) => n.replace(/\s*[（(].*$/, "");
  return Object.keys(FORM_TYPE).find((n) => base(n) === base(name) && FORM_TYPE[n] === type) ?? name;
}

/** 画像ファイル → 認識した行の文字(上から下の順)。返り値の配列の nick に、Lv の右の名前が入る */
export async function readLines(file, onStage = () => {}) {
  report = onStage;
  report("文字認識の部品を読み込み中");
  let worker, r;
  try {
    worker = await withTimeout(getWorker(), 120000, "読み取りの準備が終わりません。通信のよい場所で、ページを開き直してください");
    report("文字を読み取り中");
    r = await withTimeout(worker.recognize(file, {}, { blocks: true }), 90000, "文字の読み取りが終わりません。ページを開き直してください");
  } catch (e) {
    workerPromise = null; // 次はつくり直す
    throw e;
  }
  const lines = [];
  for (const b of r.data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) lines.push({ y: l.bbox.y0, x: l.bbox.x0, text: l.text, bbox: l.bbox, words: l.words });
  lines.sort((a, b) => a.y - b.y || a.x - b.x);
  const lvLine = lines.find((l) => LV_TOKEN.test(l.text.normalize("NFKC")));
  let nick = "";
  let canEvolve = null;
  let type = null;
  if (lvLine) {
    type = await readType(file, lvLine).catch(() => null);
    canEvolve = await readEvolveButton(file, lvLine).catch(() => null);
    nick = await readName(worker, file, lvLine).catch(() => "");
    const level = await readLevel(worker, file, lvLine).catch(() => null); // 失敗したら最初の読み取りのまま
    if (level !== null) lvLine.text = lvLine.text.normalize("NFKC").replace(LV_TOKEN, `Lv.${level} `);
  }
  return Object.assign(lines.map((l) => l.text.trim()).filter(Boolean), { nick, canEvolve, type });
}

// ---------- 認識結果から値を取り出す(純粋関数。tests/tests.js で検証) ----------
const KANA_RUN = /[ぁ-ゟ゠-ヿ一-龥ー]+/g;
const STOP_LINE = /キャンセル|あげる|[ー−-]\s*10|\+\s*10|十\s*10/;
const SKIP_LINE = /EXP|次の|レベル|使用/;

// アメの絵が「7」などの1桁の数字に誤読されて、本物の数字の前に付くことがある。数字が複数あるときは桁数が最大のものを選ぶ
function pickNumber(text, tieLast) {
  const toks = (text.match(/\d[\d,，.]*/g) ?? []).map((t) => t.replace(/\D/g, "")).filter(Boolean);
  let best = null;
  for (const t of toks) if (best === null || t.length > best.length || (tieLast && t.length === best.length)) best = t;
  return best === null ? null : Number(best);
}

/**
 * lines: 認識した行の文字列の配列。返り値: 見つからなかった項目は null
 *   layout: "levelup"(レベルアップ画面) / "detail"(ポケモン詳細画面)
 *   nameRuns: 名前の候補(Lv行の文字、「○○のアメ」の○○)。matchBest で一覧に合わせる
 */
export function parseLevelUp(lines) {
  const L = lines.map((s) => String(s).normalize("NFKC").trim()).filter(Boolean);
  const out = { layout: "levelup", level: null, nameText: "", nameRuns: [], candyName: "", candy: null, shards: null };
  let start = -1;
  for (let i = 0; i < L.length; i++) {
    const m = L[i].match(/L[vyV][.,:·]?\s*(\d{1,2})\s*(.*)$/);
    if (!m) continue;
    const lv = Number(m[1]);
    if (lv < 1 || lv > 70) continue;
    out.level = lv;
    out.nameRuns = (m[2].match(KANA_RUN) ?? []);
    start = i;
    break;
  }
  // 「○○のアメ」の行(○○は名前)。名前の候補に足す
  for (const l of L) {
    const m = l.match(/([ぁ-ゟ゠-ヿ一-龥ー]+)のアメ(?!の使用)/);
    if (m && !/使用/.test(l)) { out.nameRuns.push(m[1]); out.candyName ||= m[1]; }
  }
  out.nameText = [...out.nameRuns].sort((a, b) => b.length - a.length)[0] ?? "";

  const isLevelUp = L.some((l) => /使用個数|キャンセル|あげる/.test(l));
  if (!isLevelUp) {
    // ポケモン詳細画面: 「(アメの絵) 1007  あとEXP 537」の、あとEXPより左の数字がアメの所持数
    out.layout = "detail";
    for (let i = Math.max(start, 0); i < L.length; i++) {
      // 「あと」は誤読されることがある(「あぁと」など)ので、「EXP」より左を見る
      const m = L[i].match(/^(.*?)E\s*X\s*P/);
      if (!m) continue;
      const v = pickNumber(m[1], true);
      if (v !== null) { out.candy = v; break; }
    }
    // 「あとEXP」を誤読したときの予備: 「○○のアメ」の行のすぐ下(2行まで)にある最初の数字
    if (out.candy === null) {
      const k = L.findIndex((l) => /[ぁ-ゟ゠-ヿ一-龥ー]のアメ/.test(l) && !/使用/.test(l));
      for (let i = k + 1; k >= 0 && i <= k + 2 && i < L.length; i++) {
        const v = pickNumber(L[i].split(/E\s*X\s*P/)[0], false);
        if (v !== null) { out.candy = v; break; }
      }
    }
    if (out.candy !== null && out.candy > 9999) out.candy = null; // アメの所持上限は9,999
    return out;
  }
  // レベルアップ画面: Lv行より下で、ボタン行より上の「数字の行」を拾う(1つ目=アメ、2つ目=かけら)
  const nums = [];
  for (let i = start + 1; i < L.length; i++) {
    if (STOP_LINE.test(L[i])) break;
    if (SKIP_LINE.test(L[i])) continue;
    const t = L[i].match(/\d[\d,，.]*/);
    if (!t) continue;
    const v = Number(t[0].replace(/\D/g, ""));
    if (Number.isFinite(v)) nums.push(v);
  }
  if (nums.length >= 2) {
    out.candy = nums[0];
    out.shards = nums[1];
  } else if (nums.length === 1) {
    // アメの所持上限は9,999。それより大きければ、かけらの行だけ読めたとみなす
    if (nums[0] > 9999) out.shards = nums[0];
    else out.candy = nums[0];
  }
  return out;
}

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** 認識した名前を、一覧の中で一番近い名前に合わせる。近いものが無ければ null */
export function matchName(text, names) {
  const q = normalize(text);
  if (!q) return null;
  let best = null;
  for (const n of names) {
    const d = lev(q, normalize(n));
    if (best === null || d < best.dist) best = { name: n, dist: d };
    if (d === 0) break;
  }
  const limit = q.length <= 4 ? 1 : 2;
  return best && best.dist <= limit ? best : null;
}

/**
 * 画面の名前(呼び名)を、種類名か呼び名かに分ける。
 * 種類名そのもの(長い名前は1文字の誤読まで)なら { name }、それ以外は { nick }。
 */
export function splitNick(text, names) {
  if (!text) return {};
  const m = matchName(text, names);
  if (m && (m.dist === 0 || (m.dist === 1 && m.name.length >= 4 && m.name.length === text.length && !/[0-9A-Za-z]/.test(text)))) return { name: m.name };
  return { nick: text.slice(0, 20) };
}

/**
 * 進化ボタンの有無から、同じ系統のどれかを1つに絞れればその名前、絞れなければ null。
 * family: 同じ系統の {name, rem}。姿違い(かっこ付き)は、タイプの色で分かるときだけ選ぶ。
 */
export function guessByEvolve(family, canEvolve, type = null) {
  if (canEvolve === null || canEvolve === undefined) return null;
  const stage = family.filter((p) => (p.rem > 0) === canEvolve);
  const typed = stage.filter((p) => type && FORM_TYPE[p.name] === type);
  const c = typed.length ? typed : stage.filter((p) => !/[(（]/.test(p.name));
  return c.length === 1 ? c[0].name : null;
}

/** 名前の候補をすべて試して、一覧に一番近いものを返す */
export function matchBest(runs, names) {
  let best = null;
  for (const r of runs) {
    const m = matchName(r, names);
    if (m && (!best || m.dist < best.dist)) best = m;
  }
  return best;
}
