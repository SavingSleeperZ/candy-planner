import { makeEngine, allocate, boostTotal, MODES, DEFAULT_BOOST_CAP, DEFAULT_CAP, familyKey, usableAt, candyBreakdown, harmonizeOwned, autoPlan } from "./calc.js";
import { search } from "./search.js";
import { readLines, parseLevelUp, matchBest, splitNick, guessByEvolve, applyForm } from "./ocr.js";

const KEY = "scp.v1";
const $ = (s, r = document) => r.querySelector(s);
const fmt = (n) => Number(n).toLocaleString("ja-JP");
const NATURES = [["up", "▲", "EXP上昇"], ["neutral", "―", "EXP無補正"], ["down", "▼", "EXP下降"]];
const EXP_TYPES = [600, 900, 1080, 1320];

let engine, pokemon;
let state;
const openRows = new Set(); // 一覧で「調整」を開いている行

// ---------- 状態の保存・復元 ----------
// 見た目(css/style.css の html[data-theme])。値はブラウザ上部の色
const THEMES = { zunda: "#ffffff", midnight: "#1b2150", sakura: "#ffffff" };
function applyTheme() {
  const theme = state.settings.theme;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEMES[theme]);
  for (const b of document.querySelectorAll("#themeSeg button")) {
    b.classList.toggle("on", b.dataset.themeName === theme);
    b.setAttribute("aria-pressed", String(b.dataset.themeName === theme));
  }
}
function initTheme() {
  for (const b of document.querySelectorAll("#themeSeg button"))
    b.addEventListener("click", () => { state.settings.theme = b.dataset.themeName; applyTheme(); saveSoon(); });
  applyTheme();
}
const defaults = () => ({
  settings: { ownedShards: 0, boostMult: 5, miniMult: 4, boostCap: DEFAULT_BOOST_CAP, boostKind: "boost", boostMode: "boostTo50", evoMigrated: true, theme: "zunda" },
  rows: [],
});
// 開発用かどうかはアドレスで判定する(自分のPC・家庭内LAN・Tailscale なら開発)。
// それ以外は本番とし、開発用の機能は出さない。「?dev=0」で本番の見え方を確認できる(本番で開発用を出す指定はない)
const DEV = /^(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|.+\.ts\.net)$/.test(location.hostname)
  && new URLSearchParams(location.search).get("dev") !== "0";
document.documentElement.toggleAttribute("data-dev", DEV);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const int = (v, min, max, fb = min) => {
  const n = Math.floor(Number(String(v).replace(/[,\s]/g, "")));
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fb;
};
function newRow(o = {}) {
  return { id: uid(), name: "", nick: "", candyType: "", expType: 600, nature: "neutral", startLv: 1, targetLv: 30, boost: 0, mini: 0, normal: 0, owned: null, evo: false, evoCost: 0, boostUntil: null, follow: false, ...o };
}
function sanitize(raw) {
  const d = defaults();
  const s = raw?.settings ?? {};
  d.settings = {
    ownedShards: int(s.ownedShards, 0, 1e9, 0),
    boostMult: 5, // かけら倍率はゲームの値で固定(アメブ5倍・ミニ4倍)
    miniMult: 4,
    boostCap: int(s.boostCap, 0, 1e9, DEFAULT_BOOST_CAP),
    boostKind: s.boostKind === "mini" ? "mini" : "boost",
    boostMode: Object.hasOwn(MODES, s.boostMode) ? s.boostMode : "boostTo50",
    evoMigrated: s.evoMigrated === true,
    theme: Object.hasOwn(THEMES, s.theme) ? s.theme : "zunda",
  };
  d.rows = (Array.isArray(raw?.rows) ? raw.rows : []).map((r) =>
    newRow({
      id: typeof r.id === "string" ? r.id : uid(),
      name: String(r.name ?? "").slice(0, 40),
      nick: String(r.nick ?? "").slice(0, 20),
      candyType: String(r.candyType ?? "").slice(0, 40),
      expType: EXP_TYPES.includes(Number(r.expType)) ? Number(r.expType) : 600,
      nature: ["up", "down"].includes(r.nature) ? r.nature : "neutral",
      startLv: int(r.startLv, 1, DEFAULT_CAP, 1),
      targetLv: int(r.targetLv, 1, DEFAULT_CAP, 30),
      boost: int(r.boost, 0, 1e6, 0),
      mini: int(r.mini, 0, 1e6, 0),
      normal: int(r.normal, 0, 1e6, 0),
      owned: r.owned === null || r.owned === undefined || r.owned === "" ? null : int(r.owned, 0, 9999, 0),
      evo: r.evo === true,
      evoCost: int(r.evoCost, 0, 9999, 0),
      boostUntil: r.boostUntil === null || r.boostUntil === undefined ? null : int(r.boostUntil, 0, DEFAULT_CAP, 0),
      follow: r.follow === true,
    })
  );
  harmonizeOwned(d.rows);
  return d;
}
function load() {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY)));
  } catch {
    return defaults();
  }
}
let saveTimer;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* 容量超過などは無視(次回保存で再試行) */
    }
  }, 500);
}

// ---------- 所持アメの上限 ----------
// owned が null(未入力)なら上限なし。進化に使う分(evo がオンのとき evoCost)は差し引く。
// 同じ系統(アメの種類が同じ。空なら名前が同じ)の行は、所持アメを共有する。上の行が使った分を先に差し引く。
const usable = (r) => usableAt(state.rows, state.rows.indexOf(r));
function setPool(row, v) { for (const x of state.rows) if (familyKey(x) === familyKey(row)) x.owned = v; }
function joinPool(row) { // 名前を変えた行は、移った先の系統の所持アメに合わせる
  const other = state.rows.find((x) => x !== row && familyKey(x) === familyKey(row) && x.owned !== null);
  if (other) row.owned = other.owned;
}
const rowLabel = (r) => `${state.rows.indexOf(r) + 1}番目 ${r.name || "名前なし"}${r.nick ? `(${r.nick})` : ""}`;
// 画面に出ていない行が自動調整されたときの知らせ(8秒)
let notices = [];
function notice(text) {
  notices.push(text);
  setTimeout(() => { notices.shift(); refresh(); }, 8000);
}
const PLAN_KEYS = ["boost", "mini", "normal"];
// 計画の合計が使えるアメを超えたら、keep 以外を 通常→ミニ→アメブ の順に減らす
const PLAN_LABEL = { boost: "アメブ", mini: "ミニ", normal: "通常" };
function clampPlan(r, keep) {
  const before = { boost: r.boost, mini: r.mini, normal: r.normal };
  let over = r.boost + r.mini + r.normal - usable(r);
  for (const k of ["normal", "mini", "boost"]) {
    if (over <= 0) break;
    if (k === keep) continue;
    const cut = Math.min(r[k], over);
    r[k] -= cut;
    over -= cut;
  }
  if (over > 0 && keep) r[keep] -= Math.min(r[keep], over);
  const parts = PLAN_KEYS.filter((k) => before[k] !== r[k]).map((k) => `${PLAN_LABEL[k]} ${fmt(before[k])}→${fmt(r[k])}`);
  return parts.length ? parts.join(" / ") : null;
}
// 自動調整したことを、点滅と文章で知らせる
function flash(row, text) {
  logEv("自動調整", { ...ctxOfRow(row), text, usable: usable(row) });
  notice(`${rowLabel(row)}: 同じ系統の所持アメが足りないため、使う数を調整しました(${text})`);
}

// ---------- アメのゲージ(目標Lvまでに必要なアメを100%として「アメブ」「ミニ」「通常」で色分け。空きが不足分) ----------
function gaugeParts(r, c) {
  const used = r.boost + r.mini + r.normal;
  const short = c.gap.short; // 目標Lvまで、あと必要な通常アメ
  const need = short > 0 ? used + short : Math.max(0, used - c.gap.surplus);
  const total = Math.max(need, used, 1);
  const w = (v) => `width:${((v / total) * 100).toFixed(2)}%`;
  const bar = h("span", { class: "gauge", role: "img", "aria-label": `目標Lvまで必要なアメ${need}個のうち、アメブ${r.boost}個、ミニ${r.mini}個、通常${r.normal}個、不足${short}個` },
    ...(need === 0 ? [h("span", { class: "g-normal", style: "width:100%" })]
      : PLAN_KEYS.filter((k) => r[k]).map((k) => h("span", { class: `g-${k}`, style: w(r[k]) }))),
    short > 0 ? h("span", { class: "g-short", style: w(short) }) : null);
  const b = candyBreakdown(state.rows, state.rows.indexOf(r));
  // 一覧の「調整」内: 常に出ている行(必要・所持・進化・アメブ・通常・余り/不足)に無いものだけ
  const extra = !b?.others ? null : h("span", { class: "glegend" },
    b?.others ? h("span", { class: "k-other", text: `上の子が使う ${fmt(b.others)}` }) : null);
  const boosted = r.boost + r.mini;
  return { bar, extra, evo: r.evo ? r.evoCost : 0, need, short, rest: b?.rest, boostAt: (boosted / total) * 100, usedAt: (used / total) * 100 };
}

// ---------- 計算 ----------
const shardMult = () => ({ boost: state.settings.boostMult, mini: state.settings.miniMult, normal: 1 });
const planOf = (r) => ({ boost: r.boost, mini: r.mini, normal: r.normal });
function compute(r) {
  const args = { startLv: r.startLv, expType: r.expType, nature: r.nature, plan: planOf(r), shardMult: shardMult() };
  const sim = engine.simulate(args);
  const g = engine.gap({ ...args, targetLv: r.targetLv });
  return { sim, gap: g, reached: sim.endLv >= r.targetLv };
}
function applyPreset(r, mode) {
  const { counts } = engine.preset({
    startLv: r.startLv, targetLv: r.targetLv, expType: r.expType, nature: r.nature,
    mode, boostKind: state.settings.boostKind, shardMult: shardMult(),
  });
  r.boost = counts.boost;
  r.mini = counts.mini;
  r.normal = counts.normal;
  r.follow = false;
}
// 使う数を、今の所持アメ・Lv・並び順に合わせて入れ直す。通常アメは手入力できないので常に自動。
// アメブは「Lv○○まで」を選んだ行だけ追従させる(follow)。おまかせ配分の後は、決めた個数のまま
function syncPlan(r) {
  const kind = state.settings.boostKind;
  const args = { startLv: r.startLv, expType: r.expType, nature: r.nature, shardMult: shardMult() };
  const room = usable(r);
  if (r.follow && r.boostUntil !== null) {
    const count = engine.preset({ ...args, targetLv: Math.min(r.boostUntil, r.targetLv), mode: "boostMax", boostKind: kind }).counts[kind];
    r.boost = 0;
    r.mini = 0;
    r[kind] = Math.min(count, room);
  }
  // 所持アメが未入力で何も決めていない行は「未設定」のままにする
  if ((r.owned === null || r.owned === undefined) && r.boost + r.mini + r.normal === 0 && r.boostUntil === null) return;
  const short = engine.gap({ ...args, targetLv: r.targetLv, plan: { boost: r.boost, mini: r.mini, normal: 0 } }).short;
  r.normal = Math.max(0, Math.min(short, room - r.boost - r.mini));
}

// ---------- 画面: 行 ----------
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k) e.append(k);
  return e;
}
function field(label, input) {
  return h("label", { class: "f" }, label, input);
}
function numInput(row, key, min, max, extra = {}) {
  const el = h("input", { type: "number", inputmode: "numeric", min, max, ...extra });
  el.value = row[key];
  el.addEventListener("input", () => {
    row[key] = el.value === "" ? (key === "startLv" || key === "targetLv" ? 1 : 0) : int(el.value, min, max, min);
    refresh();
  });
  el.addEventListener("change", () => {
    el.value = row[key];
  });
  el.addEventListener("focus", () => el.select());
  return el;
}

// showModal は最初のボタンを選択状態にする(押し込まれたように見える)ので、枠そのものに選択を移す
function openDialog(dlg) {
  dlg.showModal();
  dlg.focus();
}

// ---------- このポケモンの初期値設定(歯車) ----------
// 読み取りで自動入力される値。ふだんは触らないので、一覧の「調整」内の歯車から開く
function openSettings(row) {
  const name = h("input", { type: "text", placeholder: "ポケモン名(ひらがなでも検索)", autocomplete: "off", spellcheck: "false" });
  name.value = row.name;
  const sug = h("ul", { class: "suggest", hidden: "" });
  const exp = h("select", {}, ...EXP_TYPES.map((t) => h("option", { value: t, text: `${t}` })));
  exp.value = String(row.expType);
  exp.addEventListener("change", () => { row.expType = Number(exp.value); refresh(); });
  const candyType = h("input", { type: "text", list: "ocrNames", maxlength: "40", autocomplete: "off", placeholder: "空なら名前と同じ(進化後は進化前の名前)" });
  candyType.value = row.candyType ?? "";
  candyType.addEventListener("input", () => { row.candyType = candyType.value.trim().slice(0, 40); joinPool(row); refresh(); });

  // 名前を直したときに、アメの共有が切れないようにする: アメの種類が空で、元の名前が一覧にある正式な名前なら、元の名前をアメの種類として残す
  const anchorFamily = (newName) => {
    if (!row.candyType && row.name !== newName && pokemon.some((p) => p.name === row.name)) {
      row.candyType = row.name;
      candyType.value = row.candyType;
    }
  };
  const hide = () => { sug.hidden = true; sug.replaceChildren(); };
  const pick = (p) => {
    anchorFamily(p.name);
    row.name = p.name;
    joinPool(row);
    row.expType = p.exp;
    name.value = p.name;
    exp.value = String(p.exp);
    hide();
    refresh();
  };
  name.addEventListener("input", () => {
    anchorFamily(name.value);
    row.name = name.value;
    joinPool(row);
    const exact = pokemon.find((p) => p.name === row.name);
    if (exact) { row.expType = exact.exp; exp.value = String(exact.exp); }
    const hits = search(pokemon, row.name, 8);
    sug.replaceChildren(...hits.map((p) =>
      h("li", { onpointerdown: (e) => { e.preventDefault(); pick(p); } },
        h("span", { text: p.name }), h("span", { class: "t", text: p.exp === 600 ? "" : `${p.exp}タイプ` }))));
    sug.hidden = hits.length === 0;
    refresh();
  });
  name.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); const p = search(pokemon, name.value, 1)[0]; if (p) pick(p); }
    if (e.key === "Escape" && !sug.hidden) { e.preventDefault(); hide(); }
  });
  name.addEventListener("blur", () => setTimeout(hide, 120));

  const nick = h("input", { type: "text", maxlength: "20", placeholder: "同じ種類を見分ける用" });
  nick.value = row.nick ?? "";
  nick.addEventListener("input", () => { row.nick = nick.value.slice(0, 20); refresh(); });
  const start = numInput(row, "startLv", 1, DEFAULT_CAP);
  const owned = h("input", { type: "number", inputmode: "numeric", min: 0, max: 9999, placeholder: "未入力" });
  owned.value = row.owned ?? "";
  let before = null; // 入力を始める前のアメブの数
  owned.addEventListener("input", () => {
    before?.forEach(([x, boost, mini]) => Object.assign(x, { boost, mini }));
    setPool(row, owned.value === "" ? null : int(owned.value, 0, 9999, 0));
    refresh();
  });
  owned.addEventListener("change", () => { owned.value = row.owned ?? ""; });
  owned.addEventListener("focus", () => { before = state.rows.map((x) => [x, x.boost, x.mini]); owned.select(); });
  const shared = state.rows.filter((x) => familyKey(x) === familyKey(row)).length;

  const evo = h("input", { type: "checkbox" });
  evo.checked = row.evo;
  evo.addEventListener("change", () => { row.evo = evo.checked; refresh(); });
  const evoCost = numInput(row, "evoCost", 0, 9999);
  const evoChips = h("div", { class: "chips" }, h("span", { class: "l", text: "進化アメ:" }),
    ...[20, 40, 80, 100, 120].map((t) => h("button", { type: "button", text: t, onclick: () => {
      row.evoCost = t; evoCost.value = t; row.evo = true; evo.checked = true; refresh();
    } })));

  const dlg = $("#rowDialog");
  const body = $("#rowDialogBody");
  body.dataset.id = row.id;
  body.replaceChildren(
    h("label", { class: "f wide" }, "ポケモン名", h("div", { class: "namewrap" }, name, sug)),
    h("label", { class: "f wide" }, "呼び名(任意)", nick),
    h("div", { class: "r2" }, field("現在Lv", start), field(shared > 1 ? `所持アメ(個・${shared}体で共有)` : "所持アメ(個)", owned)),
    h("div", { class: "rowctl" }, natureSelect(row)),
    h("div", { class: "r2" }, h("label", { class: "chk" }, evo, "進化に使う"), field("進化に必要(個)", evoCost)),
    evoChips,
    h("div", { class: "r2" }, field("EXPタイプ", exp)),
    h("label", { class: "f wide" }, "アメの種類(同じ系統で所持アメを共有)", candyType));
  openDialog(dlg);
  if (!row.name) name.focus();
}

function renderRows() {
  const box = $("#rows");
  if (state.rows.length === 0) box.replaceChildren(h("p", { class: "empty", text: "「✨ お手軽設定」か「＋ 追加」から始めてください" }));
  else if (!$("#list")) box.replaceChildren(h("div", { class: "list", id: "list" }));
  refresh();
}
// ---------- 一覧の並べ替え(長押ししてドラッグ) ----------
const HOLD_MS = 400; // この時間、指を動かさずに押し続けると並べ替えになる(先に動けば普通のスクロール)
let drag = null; // { card, y, grab, raf }
let holdTimer = null;
let holdAt = null;
let dragEndedAt = 0; // 並べ替え直後のクリックで詳細画面が開かないようにする

function placeDragged() {
  const { card, y, grab } = drag;
  const box = card.parentNode;
  const cards = [...box.querySelectorAll(".itemcard")];
  const i = cards.indexOf(card);
  const middle = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  card.style.transform = "";
  const height = card.getBoundingClientRect().height;
  const center = y - grab + height / 2;
  if (i > 0 && center < middle(cards[i - 1])) box.insertBefore(card, cards[i - 1]);
  else if (i < cards.length - 1 && center > middle(cards[i + 1])) box.insertBefore(card, cards[i + 1].nextSibling);
  card.style.transform = `translateY(${y - grab - card.getBoundingClientRect().top}px)`;
}
function dragScroll() {
  if (!drag) return;
  const edge = 80;
  const top = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  const moved = drag.y - drag.startY; // 長押ししただけでは画面を動かさない
  const dy = moved > 10 && drag.y > window.innerHeight - edge ? 8 : moved < -10 && drag.y < Math.max(top, 0) + 40 ? -8 : 0;
  if (dy) { window.scrollBy(0, dy); placeDragged(); }
  drag.raf = requestAnimationFrame(dragScroll);
}
function holdStart(card, x, y, now = false) { // now: つまみ(≡)を触ったときは待たずに並べ替えを始める
  holdEnd();
  holdAt = { x, y };
  const begin = () => {
    drag = { card, y, startY: y, grab: y - card.getBoundingClientRect().top };
    card.classList.add("dragging");
    navigator.vibrate?.(20);
    drag.raf = requestAnimationFrame(dragScroll);
  };
  if (now) begin();
  else holdTimer = setTimeout(begin, HOLD_MS);
}
function holdMove(x, y) {
  if (drag) { drag.y = y; placeDragged(); return true; }
  if (holdAt && Math.hypot(x - holdAt.x, y - holdAt.y) > 8) { clearTimeout(holdTimer); holdAt = null; }
  return false;
}
function holdEnd() {
  clearTimeout(holdTimer);
  holdAt = null;
  if (!drag) return;
  const { card, raf } = drag;
  cancelAnimationFrame(raf);
  drag = null;
  dragEndedAt = Date.now();
  card.classList.remove("dragging");
  card.style.transform = "";
  const order = [...card.parentNode.querySelectorAll(".itemcard")].map((el) => el.dataset.id);
  const before = state.rows.map((r) => r.id).join();
  state.rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  if (state.rows.map((r) => r.id).join() !== before) logEv("並べ替え", { rows: order.length });
  renderRows();
}
function attachDrag(card, handle) {
  handle.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) holdStart(card, e.touches[0].clientX, e.touches[0].clientY, !!e.target.closest?.(".grip"));
    else holdEnd();
  }, { passive: true });
  handle.addEventListener("touchmove", (e) => {
    if (holdMove(e.touches[0].clientX, e.touches[0].clientY)) e.preventDefault(); // 並べ替え中は画面を動かさない
  }, { passive: false });
  handle.addEventListener("touchend", holdEnd);
  handle.addEventListener("touchcancel", holdEnd);
  handle.addEventListener("contextmenu", (e) => e.preventDefault());
  // PC のマウス
  handle.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    holdStart(card, e.clientX, e.clientY, !!e.target.closest?.(".grip"));
    const move = (ev) => holdMove(ev.clientX, ev.clientY);
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); holdEnd(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}

function renderList(rowsCalc, alloc) {
  const box = $("#list");
  if (!box || drag) return; // ドラッグ中は作り直さない
  const owned = state.settings.ownedShards;
  let cutShown = false;
  const cap = state.settings.boostCap;
  let boosted = 0; // 上の行から順に足したアメブの数
  const kids = [];
  rowsCalc.forEach(({ r, c }, i) => {
    const a = alloc.rows[i];
    if (!a.ok && !cutShown) {
      cutShown = true;
      kids.push(h("div", { class: "cutline", text: "▼ ここから先は、所持かけらでは足りません" }));
    }
    // アメブの合計が上限を超える行の手前に、境目の線を出す
    if (boosted <= cap && boosted + r.boost > cap) {
      kids.push(h("div", { class: "cutline boostcut", text: `▼ ここからアメブ${fmt(cap)}個超え(残り ${fmt(cap - boosted)}個)` }));
    }
    boosted += r.boost;
    const used = r.boost + r.mini + r.normal;
    // タグ: かけらが足りない → 「かけら不足」、アメが足りず目標に届かない → 「アメ不足」(個数が未入力なら「未設定」)
    const [state_, label] = !a.ok ? ["ng", "かけら不足"] : c.reached ? ["ok", "OK"] : ["warn", used === 0 && r.owned !== 0 ? "未設定" : "アメ不足"];
    const g = gaugeParts(r, c);
    const boostLv = r.boost || r.mini
      ? engine.simulate({ startLv: r.startLv, expType: r.expType, nature: r.nature, plan: { boost: r.boost, mini: r.mini, normal: 0 } }).endLv
      : 0;
    const open = openRows.has(r.id);
    const main = h("button", { type: "button", class: "item", "aria-expanded": String(open), onclick: () => {
      if (Date.now() - dragEndedAt <= 400) return; // 並べ替えた直後のタップは無視
      if (open) openRows.delete(r.id); else openRows.add(r.id);
      refresh();
    } },
        h("span", { class: "lead" },
          h("span", { class: "idx", text: i + 1 }),
          rowsCalc.length > 1 ? h("span", { class: "grip", "aria-hidden": "true", text: "≡" }) : null),
        h("span", { class: "mid" },
          h("span", { class: "nmrow" },
            h("span", { class: "nm", text: (r.name || "(名前なし)") + (r.nick ? `(${r.nick})` : "") }),
            r.nature === "neutral" ? null : h("span", { class: `natbadge ${r.nature}`, text: r.nature === "up" ? "▲EXP上昇" : "▼EXP下降" })),
          markedGauge(r, c, g, boostLv)),
        h("span", { class: "side" },
          h("span", { class: `tag ${state_}`, text: label })),
          // 閉じているときに出すのは「何を何個使うか」と不足だけ
          h("span", { class: "uses" },
            h("span", { class: "k-boost" }, "アメブ ", h("b", { text: fmt(r.boost) })),
            r.mini ? h("span", { class: "k-mini" }, "ミニ ", h("b", { text: fmt(r.mini) })) : null,
            h("span", { class: "k-normal" }, "通常 ", h("b", { text: fmt(r.normal) })),
            g.short > 0 ? h("span", { class: "k-short" }, "不足 ", h("b", { text: fmt(g.short) })) : null),
        // カードが開くことが分かるように、下端に帯を出す
        h("span", { class: "morebar" }, open ? "閉じる " : "調整する ", h("i", { text: open ? "▲" : "▼" })));
    const card = h("div", { class: `itemcard ${state_}${open ? " open" : ""}`, "data-id": r.id },
      main,
      open ? h("div", { class: "adjpanel" },
        // 「必要」は進化ぶんを含む合計
        h("div", { class: "facts" },
          h("span", { text: `必要 ${fmt(g.evo + r.boost + r.mini + r.normal + Math.max(0, g.short))}` }),
          g.evo ? h("span", { class: "k-evo", text: `うち進化 ${fmt(g.evo)}` }) : null,
          h("span", { text: `所持 ${g.rest === undefined ? "―" : fmt(r.owned)}` }),
          h("span", { text: `余り ${g.rest === undefined ? "―" : fmt(g.rest)}` }),
          h("span", { class: "expbadge", text: `${r.expType}タイプ` })),
        h("div", { class: "rowctl" }, targetSelect(r), boostSelect(r)),
        g.extra,
        h("button", { type: "button", class: "gear", text: "⚙ このポケモンの初期値設定", onclick: () => openSettings(r) }),
        h("button", { type: "button", class: "del", text: "この子を削除", onclick: () => {
          if (!confirm(`「${r.name || "名前なし"}」を削除しますか？`)) return;
          state.rows.splice(state.rows.indexOf(r), 1);
          openRows.delete(r.id);
          renderRows();
        } })) : null);
    attachDrag(card, main);
    kids.push(card);
  });
  box.replaceChildren(...kids);
}

// 一覧のゲージ: 両端に現在Lvと目標Lv、境目の上に▼(アメブの終わり / アメが足りず止まるLv)
function markedGauge(r, c, g, boostLv) {
  const marks = [];
  // 左の目印は「50▼」、右の目印は「▼55」にして、近くても重ならないようにする。端では向きを入れ替える
  // parts は [種類, Lv]。2つが端で近いときは1つの目印にまとめる。Lv が null なら▼だけ
  const mark = (pos, parts, leftSide) => {
    const left = pos < 14 ? false : pos > 86 ? true : leftSide;
    const nums = parts.flatMap(([, lv], i) => lv === null ? [] : [i ? "・" : null, h("span", { text: String(lv) })]);
    const arrow = h("span", { class: parts[parts.length - 1][0], text: "▼" });
    marks.push(h("span", { class: "mark", style: `${left ? "right" : "left"}:calc(${(left ? 100 - pos : pos).toFixed(2)}% - .45em)` },
      ...(left ? [...nums, arrow] : [arrow, ...nums])));
  };
  const boost = boostLv && boostLv < r.targetLv ? ["boost", boostLv] : null;
  const stop = !c.reached && g.usedAt > 0 ? ["stop", c.sim.endLv] : null;
  if (boost && stop && boost[1] === stop[1]) {
    // 同じLvは数字を1回だけ。境目に「59▼」、止まる位置には▼だけを出す(ほぼ重なるときは1つ)
    if (g.usedAt - g.boostAt < 4) mark(g.usedAt, [stop], false);
    else {
      mark(g.boostAt, [boost], true);
      mark(g.usedAt, [["stop", null]], false);
    }
  }
  else if (boost && stop && g.usedAt - g.boostAt < 16 && (g.boostAt < 14 || g.usedAt > 86)) mark(g.usedAt, [boost, stop], false);
  else {
    if (boost) mark(g.boostAt, [boost], true);
    if (stop) mark(g.usedAt, [stop], false);
  }
  return h("span", { class: "lvgauge" },
    h("span", { class: "end", text: `Lv${r.startLv}` }),
    h("span", { class: "track" }, h("span", { class: "marks" }, ...marks), g.bar),
    h("span", { class: "end", text: `Lv${r.targetLv}` }));
}

// 一覧の行ごとの「アメブを何Lvまで使うか」。ブーストを先に使うので、今のLvはブースト分だけ使ったときの到達Lv
function boostSelect(r) {
  const now = r.boost || r.mini
    ? engine.simulate({ startLv: r.startLv, expType: r.expType, nature: r.nature, plan: { boost: r.boost, mini: r.mini, normal: 0 } }).endLv
    : 0;
  const levels = [];
  // 使えるアメを全部アメブに回して届くLv。それより上は選択肢に出さず、最後に理由を1行だけ出す
  const room = usable(r);
  const reach = room === Infinity ? r.targetLv
    : engine.simulate({ startLv: r.startLv, expType: r.expType, nature: r.nature, plan: { boost: 0, mini: 0, normal: 0, [state.settings.boostKind]: room } }).endLv;
  for (let lv = r.startLv + 1; lv <= Math.min(reach, r.targetLv); lv++) levels.push(lv); // 1刻み
  if (now && !levels.includes(now)) levels.push(now);
  const sel = h("select", { "aria-label": "アメブを使うレベル" },
    h("option", { value: "0", text: "使わない" }),
    ...levels.sort((a, b) => a - b).map((lv) => h("option", { value: String(lv), text: `Lv${lv}まで` })),
    reach < r.targetLv ? h("option", { disabled: "", text: `Lv${reach + 1}以降はアメ不足` }) : null);
  sel.value = String(now);
  sel.addEventListener("change", () => setBoostUntil(r, Number(sel.value)));
  return h("label", { class: "upto" }, state.settings.boostKind === "mini" ? "ミニアメブ" : "アメブ", sel);
}
function targetSelect(r) {
  const levels = [];
  for (let lv = (Math.floor(r.startLv / 5) + 1) * 5; lv <= engine.cap; lv += 5) levels.push(lv);
  if (!levels.includes(r.targetLv)) levels.push(r.targetLv);
  const sel = h("select", { "aria-label": "目標レベル" },
    ...levels.sort((a, b) => a - b).map((lv) => h("option", { value: String(lv), text: `Lv${lv}` })));
  sel.value = String(r.targetLv);
  sel.addEventListener("change", () => {
    r.targetLv = Number(sel.value);
    setBoostUntil(r, r.boostUntil); // 新しい目標に合わせて個数を入れ直す
  });
  return h("label", {}, "目標", sel);
}
const natureOptions = () => ["neutral", "up", "down"].map((k) => h("option", { value: k, text: NATURES.find((n) => n[0] === k)[2] }));
function natureSelect(r) {
  const sel = h("select", { "aria-label": "性格(EXP獲得量)" }, ...natureOptions());
  sel.value = r.nature;
  sel.addEventListener("change", () => {
    r.nature = sel.value;
    setBoostUntil(r, r.boostUntil); // 性格に合わせて個数を入れ直す
  });
  return h("label", {}, "性格", sel);
}
function setBoostUntil(r, until) {
  r.boostUntil = until;
  r.follow = until !== null;
  const kind = state.settings.boostKind;
  const args = { startLv: r.startLv, expType: r.expType, nature: r.nature, shardMult: shardMult() };
  const limit = until === null ? null : Math.min(until, r.targetLv);
  const boosted = engine.preset({ ...args, targetLv: limit ?? r.targetLv, mode: limit === null ? state.settings.boostMode : "boostMax", boostKind: kind }).counts[kind];
  const room = usable(r);
  r.boost = 0;
  r.mini = 0;
  r[kind] = Math.min(boosted, room);
  r.normal = Math.min(engine.gap({ ...args, targetLv: r.targetLv, plan: { [kind]: r[kind], normal: 0 } }).short, room - r[kind]);
  logEv("アメブ範囲", { ...ctxOfRow(r), until });
  refresh();
}

// 画面上部の「アメブを上限のうち何個使うか」
const boostSpan = (t) => h("span", { class: t.over ? "boostsum over" : "boostsum" }, "アメブ ", h("b", { text: fmt(t.total) }), ` / ${fmt(t.cap)} 個`,
  t.over ? h("b", { class: "overby", text: `⚠ ${fmt(t.over)}個オーバー` }) : null);

// ---------- 再計算・表示更新 ----------
function refresh() {
  for (const r of state.rows) {
    const changed = clampPlan(r);
    if (changed && !$("#rowDialog").open) flash(r, changed); // 設定を入力している途中の値では知らせない
    syncPlan(r); // 上の行から順に決める(同じ系統は上の行が使った残りになる)
  }
  const rowsCalc = state.rows.map((r) => ({ r, c: compute(r) }));
  const alloc = allocate(rowsCalc.map((x) => x.c.sim.shards.total), state.settings.ownedShards);
  renderList(rowsCalc, alloc);

  // 画面上部のまとめ
  const total = rowsCalc.reduce((s, x) => s + x.c.sim.shards.total, 0);
  const owned = state.settings.ownedShards;
  const sum = $("#summary");
  if (rowsCalc.length === 0) sum.replaceChildren(h("span", { text: "ポケモンを追加してください" }));
  else {
    sum.replaceChildren(
      h("span", {}, "達成圏内 ", h("b", { text: `${rowsCalc.filter((x, i) => alloc.rows[i].ok && x.c.reached).length} / ${rowsCalc.length}` }), " 体"),
      h("span", { text: `必要合計 ${fmt(total)}` }),
      h("span", { text: owned >= total ? `余り ${fmt(owned - total)}` : `不足 ${fmt(total - owned)}` }),
      boostSpan(boostTotal(state.rows, state.settings.boostCap)));
  }

  // 警告
  const warns = [];
  const bt = boostTotal(rowsCalc.map((x) => ({ boost: x.r.boost })), state.settings.boostCap);
  if (bt.over > 0) warns.push(`アメブーストの合計が ${fmt(bt.total)} 個で、上限 ${fmt(bt.cap)} 個を ${fmt(bt.over)} 個超えています`);
  $("#warnings").replaceChildren(...[...notices, ...warns].map((t) => h("div", { class: "warnline", text: "⚠ " + t })));

  saveSoon();
}

// ---------- 全体操作・設定 ----------
function syncGlobalInputs() {
  const s = state.settings;
  $("#ownedShards").value = s.ownedShards ? fmt(s.ownedShards) : "";
  $("#setBoostCap").value = s.boostCap;
  $("#setBoostMode").value = s.boostMode;
  for (const b of $("#boostKind").children) b.classList.toggle("on", b.dataset.kind === s.boostKind);
}

function initGlobal() {
  const owned = $("#ownedShards");
  owned.addEventListener("input", () => {
    state.settings.ownedShards = int(owned.value, 0, 1e9, 0);
    // 入力中もカンマを入れる(カーソルは「数字が何桁目か」で戻す)
    const digitsBefore = owned.value.slice(0, owned.selectionStart ?? owned.value.length).replace(/\D/g, "").length;
    const text = owned.value.replace(/\D/g, "") === "" ? "" : fmt(state.settings.ownedShards);
    if (owned.value !== text) {
      owned.value = text;
      let pos = 0, seen = 0;
      while (pos < text.length && seen < digitsBefore) { if (/\d/.test(text[pos])) seen++; pos++; }
      owned.setSelectionRange(pos, pos);
    }
    refresh();
  });
  owned.addEventListener("blur", syncGlobalInputs);
  owned.addEventListener("focus", () => owned.select());
  for (const [id, key, min, max] of [["#setBoostCap", "boostCap", 0, 1e9]]) {
    $(id).addEventListener("input", () => { state.settings[key] = int($(id).value, min, max, min); refresh(); });
  }
  $("#setBoostMode").addEventListener("change", () => { state.settings.boostMode = $("#setBoostMode").value; refresh(); });
  $("#boostKind").addEventListener("click", (e) => {
    const k = e.target.dataset?.kind;
    if (!k) return;
    state.settings.boostKind = k;
    syncGlobalInputs();
    saveSoon();
  });
  $("#bulkModes").replaceChildren(...Object.entries(MODES).map(([mode, m]) =>
    h("button", { type: "button", text: `全員: ${m.label}`, onclick: () => {
      if (state.rows.length && !confirm(`全${state.rows.length}体のアメの個数を「${m.label}」で上書きします。よろしいですか？`)) return;
      for (const r of state.rows) applyPreset(r, mode);
      renderRows();
    } })));
  $("#btnAdd").addEventListener("click", () => {
    const r = newRow();
    state.rows.push(r);
    openRows.add(r.id);
    renderRows();
    openSettings(r);
  });
  $("#btnReset").addEventListener("click", () => {
    if (!confirm("すべてのデータを初期化します。元に戻せません。よろしいですか？")) return;
    state = defaults();
    syncGlobalInputs();
    renderRows();
    askShards(); // 初めて開いたときと同じ流れにする
  });
  // プリセット: ファイルに書いてある項目だけを上書きし、書いていない項目(ポケモンの行など)は今のまま残す
  $("#btnPreset").addEventListener("click", async () => {
    try {
      const raw = await fetch("data/preset.json", { cache: "no-store" }).then((r) => r.json());
      const clean = sanitize(raw);
      const next = { settings: { ...state.settings }, rows: state.rows };
      for (const k of Object.keys(raw.settings ?? {})) if (k in clean.settings) next.settings[k] = clean.settings[k];
      const rowsGiven = Array.isArray(raw.rows) && raw.rows.length > 0;
      if (rowsGiven) next.rows = clean.rows;
      const what = [
        ...(raw.settings && "ownedShards" in raw.settings ? [`所持かけら ${fmt(next.settings.ownedShards)}`] : []),
        ...(rowsGiven ? [`ポケモン${clean.rows.length}体(現在の行は置き換わります)`] : []),
      ];
      if (!what.length) { alert("プリセットに設定する項目がありません。"); return; }
      if (!confirm(`プリセットを読み込みます: ${what.join("、")}\nよろしいですか？`)) return;
      state = next;
      syncGlobalInputs();
      renderRows();
      logEv("プリセット読み込み", { what });
    } catch {
      alert("プリセットを読み込めませんでした。");
    }
  });
  $("#btnExport").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `sleep-candy-planner-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("#fileImport").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
      const next = sanitize(JSON.parse(await f.text()));
      if (!confirm(`${next.rows.length}体のデータを読み込みます。現在のデータは置き換わります。よろしいですか？`)) return;
      state = next;
      syncGlobalInputs();
      renderRows();
    } catch {
      alert("読み込めませんでした。書き出したJSONファイルを選んでください。");
    }
  });
}

// ---------- お手軽設定・おまかせ配分 ----------
let easyMode = false; // お手軽設定中は、OCR の登録後に自動配分する
function runAutoPlan() {
  if (!state.rows.length) return;
  const plans = autoPlan(engine, state.rows, {
    ownedShards: state.settings.ownedShards, boostCap: state.settings.boostCap,
    boostKind: state.settings.boostKind, shardMult: shardMult(), boostMode: state.settings.boostMode,
  });
  state.rows.forEach((r, i) => Object.assign(r, plans[i], { follow: false }));
  logEv("おまかせ配分", { rows: state.rows.length });
  renderRows();
}
let afterShards = null; // かけら入力後に続ける処理
function askShards(next = null) {
  afterShards = next;
  $("#shardsInput").value = "";
  openDialog($("#shardsDialog"));
}
// スクショの見本。pick: このあと写真を選ぶ流れのときは「スクショを選ぶ」ボタンと説明を出す
function showSample(pick = false) {
  const dlg = $("#sampleDialog");
  dlg.classList.toggle("picking", pick);
  openDialog(dlg);
}
function initEasy() {
  const dlg = $("#shardsDialog");
  const input = $("#shardsInput");
  input.addEventListener("input", () => {
    const digits = input.value.replace(/\D/g, "");
    input.value = digits === "" ? "" : fmt(int(digits, 0, 1e9, 0));
  });
  $("#shardsOk").addEventListener("click", () => {
    const v = int(input.value || 0, 0, 1e9, 0);
    if (!v) { input.focus(); return; }
    state.settings.ownedShards = v;
    syncGlobalInputs();
    refresh();
    dlg.close();
    // 続きの指定がなくても、1匹も登録がなければ、次にやること(スクショの説明)を出す
    if (afterShards) afterShards(); // ファイル選択は、このタップの中で開く必要がある(iPhone)
    else if (!state.rows.length) pickScreens();
  });
  $("#shardsLater").addEventListener("click", () => dlg.close());
  // まだ1匹も登録していない人には、写真を選ぶメニューを出す前に、何を選ぶのかを説明する
  const pickScreens = () => {
    easyMode = true;
    if (state.rows.length) $("#fileOcr").click();
    else showSample(true);
  };
  // 上の欄に直接入力した場合は、0 の状態から初めて入れたときだけ(直すたびには出さない)
  let wasZero = false;
  $("#ownedShards").addEventListener("focus", () => { wasZero = !state.settings.ownedShards; });
  $("#ownedShards").addEventListener("change", () => {
    if (wasZero && state.settings.ownedShards && !state.rows.length) pickScreens();
    wasZero = false;
  });
  $("#btnEasy").addEventListener("click", () => (state.settings.ownedShards ? pickScreens() : askShards(pickScreens)));
  $("#ocrBtn").addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    easyMode = false;
    if (!state.rows.length) { e.preventDefault(); showSample(true); }
  });
  $("#samplePick").addEventListener("click", () => { $("#sampleDialog").close(); $("#fileOcr").click(); });
  const auto = () => {
    if (!state.rows.length) return alert("先にポケモンを登録してください。");
    if (!confirm("全ポケモンのアメの個数を入れ直します。よろしいですか？")) return;
    runAutoPlan();
  };
  $("#btnAuto").addEventListener("click", () => (state.settings.ownedShards ? auto() : askShards(auto)));
}

// ---------- スクリーンショットから登録(OCR) ----------
let ocrRun = 0; // 読み取りの回数(キャンセルの判定用)
function initOcr() {
  const dlg = $("#ocrDialog");
  const cardsBox = $("#ocrCards");
  $("#ocrNames").replaceChildren(...pokemon.map((p) => h("option", { value: p.name })));
  let cards = []; // [{ get(): 入力された値 }]
  let busy = false;

  const numField = (label, value, miss) => {
    const input = h("input", { type: "text", inputmode: "numeric", autocomplete: "off" });
    input.value = value === null ? "" : String(value);
    if (miss) input.classList.add("miss");
    return { input, el: h("label", { class: "f" }, label, input) };
  };
  const num = (el) => (el.value.trim() === "" ? null : int(el.value, 0, 1e9, 0));

  // 間違えて選んだ画像を、登録の対象から外す(写真そのものは消えない)
  function removeButton(card, entry) {
    return h("button", { type: "button", class: "ocr-remove", text: "✕ この画像は登録しない", onclick: () => {
      cards = cards.filter((c) => c !== entry);
      card.remove();
      $("#ocrApply").disabled = cards.length === 0;
      if (!cardsBox.children.length) cardsBox.append(h("p", { class: "ocr-wait", text: "登録する画像がありません。キャンセルで閉じてください。" }));
    } });
  }

  function addCard(file, lines) {
    const parsed = parseLevelUp(lines);
    const allNames = pokemon.map((p) => p.name);
    // 「○○のアメ」の名前(系統の手がかり)を優先し、読めなければ Lv の行の名前を使う
    const m = matchBest(parsed.candyName ? [parsed.candyName] : [], allNames) ?? matchBest(parsed.nameRuns, allNames);
    // ログには、読み取った項目だけを残す(画像に写っていた文字の全文は残さない)
    logEv("OCR", { layout: parsed.layout, name: m?.name ?? null, level: parsed.level, candy: parsed.candy });
    // 上の欄は「画面の名前」(呼び名)。種類名は「アメの種類」と進化の候補ボタンから決める
    const famOf = (name) => {
      const b = pokemon.find((p) => p.name === name);
      return b?.fam ? pokemon.filter((p) => p.fam === b.fam) : [];
    };
    const shown = splitNick(lines.nick, (m ? famOf(m.name) : pokemon).map((p) => p.name));
    // 呼び名の場合は「進化」ボタンの有無で種類を推定する(レベルアップ画面では使わない)
    // 姿違い(アローラなど)は画面の名前が同じなので、「タイプ」の丸の色で区別する
    const type = parsed.layout === "detail" ? lines.type : null;
    const guessed = parsed.layout === "detail" && m ? guessByEvolve(famOf(m.name), lines.canEvolve, type) : null;
    let picked = applyForm(shown.name ?? guessed ?? m?.name ?? "", type);
    const nickIn = h("input", { type: "text", autocomplete: "off", placeholder: "名前(呼び名)", maxlength: "20" });
    nickIn.value = shown.nick ?? picked;
    const typeIn = h("input", { type: "text", list: "ocrNames", autocomplete: "off", placeholder: "アメの種類(○○のアメ)" });
    typeIn.value = m?.name ?? parsed.nameText;
    if (!typeIn.value) typeIn.classList.add("miss");
    const typeF = h("label", { class: "f wide" }, "アメの種類(画面の「○○のアメ」。同じ系統で所持アメを共有)", typeIn);
    // 種類名: 上の欄が種類名そのものならそれ、次に候補で選んだもの、どちらも系統が違えばアメの種類
    const species = () => {
      const type = typeIn.value.trim();
      const fam = famOf(type).map((p) => p.name);
      const typed = nickIn.value.trim();
      if (fam.includes(typed)) return typed;
      return fam.includes(picked) ? picked : type || (pokemon.some((p) => p.name === typed) ? typed : "");
    };
    const chips = h("div", { class: "chips" });
    const renderChips = () => {
      const cands = famOf(typeIn.value.trim());
      chips.hidden = cands.length <= 1;
      chips.replaceChildren(h("span", { class: "l", text: "進化後なら選ぶ:" }), ...cands.map((p) =>
        h("button", { type: "button", class: p.name === species() ? "on" : "", text: p.name, onclick: () => {
          // 上の欄が種類名のままなら一緒に書き換える(呼び名をつけていれば残す)
          if (!nickIn.value.trim() || pokemon.some((x) => x.name === nickIn.value.trim())) nickIn.value = p.name;
          picked = p.name;
          target.value = "";
          upd();
        } })));
    };
    const lv = numField("現在Lv", parsed.level, parsed.level === null);
    const candy = numField("所持アメ(個)", parsed.candy, parsed.candy === null);
    const status = h("div", { class: "ocr-status" });
    const target = h("select", { class: "ocr-target" });
    // 性格は画像の上部に写らないので選んでもらう。触っていなければ、更新先の行の性格を引き継ぐ
    const natureSel = h("select", {}, ...natureOptions());
    let natureTouched = false;
    natureSel.addEventListener("change", () => { natureTouched = true; });
    const natureF = h("label", { class: "f wide" }, "性格(画面の下の方にあるEXP獲得量)", natureSel);
    const syncNature = () => { if (!natureTouched) natureSel.value = state.rows.find((r) => r.id === target.value)?.nature ?? "neutral"; };
    const levelNow = () => num(lv.input);
    const nickNow = () => (nickIn.value.trim() === species() ? "" : nickIn.value.trim());
    // 同じ名前の行があれば、「どの行を更新するか / 別の個体として追加か」を選べる。
    // 既定は「Lvが今回以下で一番高い行を更新」(再読み取りの想定)。該当が無ければ「別の個体として追加」
    const upd = () => {
      const name = species();
      renderChips();
      const same = state.rows.filter((r) => familyKey(r) === familyKey({ name, candyType: typeIn.value.trim(), id: "#ocr" }));
      const keep = target.value;
      target.replaceChildren(
        ...same.map((r) => h("option", { value: r.id, text: `更新: ${state.rows.indexOf(r) + 1}番目 ${r.name}${r.nick ? `(${r.nick})` : ""}(現在Lv${r.startLv})` })),
        h("option", { value: "", text: same.length ? "別の個体として追加" : "新しく追加" }));
      if (keep && [...target.options].some((o) => o.value === keep)) target.value = keep;
      else {
        const lvNow = levelNow();
        // 呼び名が同じ行があれば、それを優先する
        const form = (n) => (n.match(/[（(](.*?)[）)]/) ?? [])[1] ?? "";
        const pool = same.filter((r) => form(r.name) === form(name) && (lvNow === null || r.startLv <= lvNow)).sort((x, y) => y.startLv - x.startLv);
        const cand = pool.find((r) => nickNow() && r.nick === nickNow()) ?? pool[0];
        target.value = cand ? cand.id : "";
      }
      target.hidden = same.length === 0;
      syncNature();
      const known = pokemon.some((p) => p.name === name);
      status.textContent = !name ? "⚠ アメの種類を入力してください(空のままだと登録されません)"
        : same.length ? `同じ系統(アメの種類)が${same.length}件登録済みです。どれを更新するか、別の個体として追加するかを選んでください`
        : known ? "新しく追加します" : "新しく追加します(一覧にない名前です。EXPタイプは600になります)";
    };
    typeIn.addEventListener("input", () => { target.value = ""; upd(); });
    target.addEventListener("change", syncNature);
    nickIn.addEventListener("input", () => { target.value = ""; upd(); });
    upd();
    const raw = h("details", { class: "ocr-raw", "data-dev-only": "" }, h("summary", { text: "読み取った文字(開発用)" }), h("pre", { text: lines.map((l) => // 呼び名の行は、読み直した名前に置き換えて表示する(表示だけ)
      lines.nick ? l.replace(/(L[vyV][.,:·]?\s*\d{1,2})\s.*$/, (_, lv) => `${lv}  ${lines.nick}`) : l).join("\n") }));
    const card = h("div", { class: "ocr-card" },
      h("div", { class: "ocr-file", text: file.name }),
      nickIn, typeF, chips, status, target,
      h("div", { class: "r2" }, lv.el, candy.el),
      natureF,
      raw);
    const entry = { get: () => ({ name: species(), family: typeIn.value.trim(), nick: nickNow(), nature: natureSel.value, targetId: target.value, level: num(lv.input), candy: num(candy.input) }) };
    card.append(removeButton(card, entry));
    cardsBox.append(card);
    cards.push(entry);
  }

  $("#fileOcr").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    if (!files.length || busy) return;
    busy = true;
    const run = ++ocrRun; // キャンセルした回の結果は捨てる
    cards = [];
    $("#ocrApply").textContent = easyMode ? "登録して自動で配分" : "この内容で登録";
    const progress = h("p", { text: "" });
    const stage = h("p", { class: "muted" });
    let stageText = "";
    const started = Date.now();
    const showStage = () => { stage.textContent = `${stageText}(${Math.round((Date.now() - started) / 1000)}秒)`; };
    const timer = setInterval(showStage, 1000);
    const onStage = (t) => { stageText = t; showStage(); };
    cardsBox.replaceChildren(h("div", { class: "ocr-wait ocr-loading", role: "status" },
      h("span", { class: "spinner", "aria-hidden": "true" }),
      progress,
      h("p", { class: "muted", text: "初回は読み取り用データ(約40MB)の読み込みで時間がかかります" }),
      stage));
    $("#ocrApply").disabled = true;
    openDialog(dlg);
    try {
      const done = [];
      for (const [i, f] of files.entries()) {
        progress.textContent = `読み取り中… ${i + 1} / ${files.length} 枚目`;
        try { done.push([f, await readLines(f, onStage)]); }
        catch (err) { done.push([f, null, err]); }
        if (run !== ocrRun) return;
      }
      cardsBox.replaceChildren();
      for (const [f, lines, err] of done) {
        if (lines) addCard(f, lines);
        else {
          const card = h("div", { class: "ocr-card" }, h("div", { class: "ocr-file", text: f.name }), h("p", { text: "読み取れませんでした: " + (err?.message ?? "不明なエラー") }));
          card.append(removeButton(card, null));
          cardsBox.append(card);
        }
      }
      $("#ocrApply").disabled = cards.length === 0;
    } finally {
      clearInterval(timer);
      if (run === ocrRun) busy = false;
    }
  });
  $("#ocrCancel").addEventListener("click", () => { ocrRun++; busy = false; dlg.close(); });
  $("#ocrApply").addEventListener("click", () => {
    let added = 0, updated = 0, skipped = 0;
    for (const c of cards.map((x) => x.get())) {
      if (!c.name) { skipped++; continue; }
      let row = c.targetId ? state.rows.find((r) => r.id === c.targetId) : null;
      const species = pokemon.find((x) => x.name === c.name);
      const evoCost = species?.evo ?? 0; // 最終進化までに必要なアメ
      if (row) {
        if (row.evo && species) row.evoCost = evoCost; // 進化していたら必要数も減らす
        if (c.nick) row.nick = c.nick.slice(0, 20);
        row.nature = c.nature;
        if (c.level !== null) row.startLv = int(c.level, 1, DEFAULT_CAP, row.startLv);
        if (c.candy !== null) setPool(row, int(c.candy, 0, 9999, 0));
        if (row.targetLv < row.startLv) row.targetLv = row.startLv;
        updated++;
      } else {
        const start = c.level === null ? 1 : int(c.level, 1, DEFAULT_CAP, 1);
        row = newRow({ name: c.name, candyType: c.family === c.name ? "" : c.family.slice(0, 40), nick: c.nick.slice(0, 20), nature: c.nature, expType: species?.exp ?? 600, evo: evoCost > 0, evoCost, startLv: start, targetLv: start >= 60 ? DEFAULT_CAP : 60, owned: c.candy === null ? null : int(c.candy, 0, 9999, 0) });
        state.rows.push(row);
        if (c.candy !== null) setPool(row, int(c.candy, 0, 9999, 0)); else joinPool(row);
        added++;
      }
    }
    logEv("OCR登録", { added, updated, skipped });
    dlg.close();
    syncGlobalInputs();
    if (easyMode) { easyMode = false; runAutoPlan(); }
    else renderRows();
  });
}

// ---------- 入力ログ(あとから動作を検証するため。この端末のブラウザ内にだけ保存) ----------
const LOG_KEY = "scp.log.v1";
const LOG_MAX = 1500;
let logBuf = [];
try { logBuf = JSON.parse(localStorage.getItem(LOG_KEY)) ?? []; } catch { logBuf = []; }
// 以前の版が保存したOCR全文・ファイル名は、起動時に消す
for (const x of logBuf) if (x.kind === "OCR") { delete x.lines; delete x.file; }
let logTimer;
function logEv(kind, data = {}) {
  if (!DEV) return; // 本番では入力ログを残さない
  logBuf.push({ t: new Date().toISOString(), kind, ...data });
  if (logBuf.length > LOG_MAX) logBuf.splice(0, logBuf.length - LOG_MAX);
  clearTimeout(logTimer);
  logTimer = setTimeout(() => { try { localStorage.setItem(LOG_KEY, JSON.stringify(logBuf)); } catch { /* 無視 */ } }, 500);
}
const snap = (r) => ({ name: r.name, startLv: r.startLv, targetLv: r.targetLv, expType: r.expType, nature: r.nature,
  owned: r.owned, evo: r.evo, evoCost: r.evoCost, boost: r.boost, mini: r.mini, normal: r.normal });
function ctxOfRow(r) {
  return { row: state.rows.indexOf(r) + 1, name: r.name };
}
function ctxOfEl(el) {
  const id = el.closest?.("#rowDialogBody, .itemcard")?.dataset.id;
  const r = id && state.rows.find((x) => x.id === id);
  return r ? { ...ctxOfRow(r), _r: r } : {};
}
function fieldName(el) {
  const lab = el.closest("label");
  const own = [...(lab?.childNodes ?? [])].find((n) => n.nodeType === 3)?.textContent?.trim();
  return own || el.getAttribute("aria-label") || el.placeholder || el.id || el.title || el.tagName.toLowerCase();
}
function initLog() {
  const pending = new Map();
  document.addEventListener("input", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    clearTimeout(pending.get(el));
    pending.set(el, setTimeout(() => {
      pending.delete(el);
      const { _r, ...c } = ctxOfEl(el);
      logEv("入力", { ...c, field: fieldName(el), value: el.type === "checkbox" ? el.checked : el.value, after: _r ? snap(_r) : undefined });
    }, 800));
  }, true);
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("button");
    if (!b) return;
    const { _r, ...c } = ctxOfEl(b);
    const label = (b.textContent || b.title || "").trim();
    setTimeout(() => logEv("ボタン", { ...c, label, after: _r ? snap(_r) : undefined }), 0); // 反映後の値を残す
  }, true);
  $("#btnLogExport").addEventListener("click", () => {
    const text = logBuf.map((x) => JSON.stringify(x)).join("\n");
    const blob = new Blob([text], { type: "text/plain" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `sleep-candy-planner-log-${new Date().toISOString().slice(0, 10)}.txt` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("#btnLogClear").addEventListener("click", () => {
    if (!confirm(`入力ログ ${logBuf.length} 件を消します。よろしいですか？`)) return;
    logBuf = [];
    localStorage.removeItem(LOG_KEY);
  });
  logEv("起動", { rows: state.rows.length });
}

// ---------- 起動 ----------
// 進化に必要なアメを引く設定ができる前に登録した子へ、一度だけ反映する(手で個数を入れた子はそのまま)
function migrateEvo() {
  if (state.settings.evoMigrated) return;
  for (const r of state.rows) {
    const cost = pokemon.find((p) => p.name === r.name)?.evo ?? 0;
    if (cost && !(r.evo && r.evoCost)) { r.evo = true; r.evoCost = cost; }
  }
  state.settings.evoMigrated = true;
  saveSoon();
}
async function main() {
  try {
    const [levels, pk] = await Promise.all([
      fetch("data/levels.json").then((r) => r.json()),
      fetch("data/pokemon.json").then((r) => r.json()),
    ]);
    engine = makeEngine(levels);
    pokemon = pk.pokemon;
  } catch (e) {
    document.body.prepend(h("div", { class: "warnline", text: "データの読み込みに失敗しました。ファイルを直接開かず、サーバー経由(GitHub Pagesなど)で開いてください。" }));
    return;
  }
  state = load();
  migrateEvo();
  initTheme();
  initGlobal();
  initLog();
  initOcr();
  $("#rowClose").addEventListener("click", () => $("#rowDialog").close());
  $("#btnSample").addEventListener("click", () => showSample());
  $("#sampleClose").addEventListener("click", () => $("#sampleDialog").close());
  $("#btnHelp").addEventListener("click", () => openDialog($("#helpDialog")));
  $("#helpClose").addEventListener("click", () => $("#helpDialog").close());
  $("#helpSample").addEventListener("click", () => showSample()); // 使い方の上に重ねて開く
  initEasy();
  syncGlobalInputs();
  renderRows();
  if (!state.settings.ownedShards) askShards();
}
main();
