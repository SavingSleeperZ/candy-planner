// ポケモン名の絞り込み検索。ひらがな/カタカナ/全角半角を区別せず、部分一致で探す。

export function normalize(s) {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)) // ひらがな→カタカナ
    .replace(/\s+/g, "");
}

/** list: [{name, ...}]。前方一致を先に、次に部分一致を返す(最大limit件) */
export function search(list, query, limit = 8) {
  const q = normalize(query);
  if (!q) return [];
  const front = [];
  const middle = [];
  for (const p of list) {
    const n = p._n ?? (p._n = normalize(p.name));
    const i = n.indexOf(q);
    if (i === 0) front.push(p);
    else if (i > 0) middle.push(p);
    if (front.length >= limit) break;
  }
  return front.concat(middle).slice(0, limit);
}
