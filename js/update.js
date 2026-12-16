// ホーム画面のアプリは、戻っても前の画面がそのまま再開される。
// 戻ったときにファイルの中身を調べ、変わっていれば「更新する」ボタンを出す(勝手には読み直さない)。
// 更新日時や ETag は使わない: GitHub Pages は同じ中身でも配信サーバーごとに値が違い、誤って出る
const FILES = ["index.html", "css/style.css", "js/app.js", "js/calc.js", "js/ocr.js", "js/nickocr.js", "js/search.js", "js/update.js", "data/pokemon.json", "data/levels.json"];

async function stamp() {
  const list = await Promise.all(FILES.map(async (f) => {
    const r = await fetch(f, { cache: "no-cache" }); // 毎回サーバーに確認する(同じなら本体は送られない)
    if (!r.ok) throw new Error(f);
    return r.text();
  }));
  return list.join("\0");
}

let loaded = null; // このページを開いた時点の版
let shown = false;

async function check() {
  if (shown || document.visibilityState !== "visible") return;
  try {
    const now = await stamp();
    if (loaded === null) { loaded = now; return; }
    if (now === loaded || shown) return; // shown: 調べている間に別の確認が先に出した
  } catch {
    return; // 圏外やサーバー停止中は何もしない
  }
  shown = true;
  const bar = document.createElement("div");
  bar.className = "updatebar";
  const text = document.createElement("span");
  text.textContent = "新しい版があります(登録した内容は残ります)";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "primary";
  btn.textContent = "更新する";
  btn.addEventListener("click", () => {
    window.scrollTo(0, 0); // 先頭に戻してから読み直す
    location.reload();
  });
  bar.append(text, btn);
  document.body.append(bar);
}

// iPhone は読み直すと前のスクロール位置を戻そうとする。中身を後から組み立てるので、
// 画面が一色のまま(触るまで描かれない)になることがある。復元を止め、組み立て後に1px動かして描き直させる
history.scrollRestoration = "manual";
window.addEventListener("load", () => setTimeout(() => {
  window.scrollTo(0, 1);
  requestAnimationFrame(() => window.scrollTo(0, 0));
}, 300));

check();
document.addEventListener("visibilitychange", check);
window.addEventListener("pageshow", check);
