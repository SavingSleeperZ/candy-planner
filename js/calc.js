// 計算ロジック(UIに依存しない純粋関数)。ブラウザ/Nodeどちらでも動く。
// 仕様の根拠は .agents/PROGRESS.md を参照。

export const DEFAULT_CAP = 70;
export const EXP_MULT = { 600: 1, 900: 1.5, 1080: 1.8, 1320: 2.2 };
export const KINDS = ["boost", "mini", "normal"]; // 使う順(低レベル側から)。差し替え可能にするため配列で持つ
export const DEFAULT_SHARD_MULT = { boost: 5, mini: 4, normal: 1 };
export const BOOST_EXP_MULT = 2; // アメブースト・ミニはEXP2倍
export const DEFAULT_BOOST_CAP = 3500; // アメブーストの全体上限(週500×7)

// アメ1個のEXP: [Lv25未満, Lv25〜29, Lv30以上] (使う時点のレベルで決まる)
const CANDY_EXP = {
  neutral: [40, 35, 25],
  up: [47, 41, 30],
  down: [33, 29, 21],
};

// 配分モード: ブーストを使う境界レベル(そのレベル未満の間ブーストを使う)
export const MODES = {
  boostMax: { label: "アメブ最優先", until: Infinity },
  boostTo50: { label: "アメブ優先(〜Lv50)", until: 50 },
  boostTo30: { label: "かけら優先(〜Lv30)", until: 30 },
  none: { label: "かけら最優先(ブーストなし)", until: 0 },
};

/** data/levels.json の中身からエンジンを作る */
export function makeEngine(levelsData, cap = DEFAULT_CAP) {
  const lv = levelsData.levels;
  const cum600 = [0, 0]; // cum600[n] = Lv n に到達するための累計EXP(600タイプ)
  const shard = [0, 0]; // shard[n] = Lv n-1 → n の間、アメ1個あたりのかけら
  for (let n = 2; n <= cap; n++) {
    if (!lv[n]) throw new Error(`levels.json に Lv${n} がありません`);
    cum600[n] = lv[n].cum;
    shard[n] = lv[n].shardPerCandy;
  }

  const cumExp = (level, expType) =>
    level <= 1 ? 0 : Math.round(cum600[level] * (EXP_MULT[expType] ?? 1));

  const candyExp = (level, nature) => {
    const t = CANDY_EXP[nature] ?? CANDY_EXP.neutral;
    return level < 25 ? t[0] : level < 30 ? t[1] : t[2];
  };

  /**
   * アメを1個ずつ使ってレベルを進める。
   * plan: { boost, mini, normal } 各個数。KINDS の順に使う。
   * 返り値: 到達Lv、種類別の使用数・かけら、使えなかった(上限で余った)個数など
   */
  function simulate({ startLv, expType = 600, nature = "neutral", plan, shardMult = DEFAULT_SHARD_MULT, startExp = 0 }) {
    let level = clampLevel(startLv, cap);
    let exp = cumExp(level, expType) + Math.max(0, startExp);
    const used = { boost: 0, mini: 0, normal: 0 };
    const shards = { boost: 0, mini: 0, normal: 0 };
    const unused = { boost: 0, mini: 0, normal: 0 };
    for (const kind of KINDS) {
      const count = Math.max(0, Math.floor(plan?.[kind] ?? 0));
      const gainMul = kind === "normal" ? 1 : BOOST_EXP_MULT;
      for (let i = 0; i < count; i++) {
        if (level >= cap) {
          unused[kind] += count - i;
          break;
        }
        exp += candyExp(level, nature) * gainMul;
        shards[kind] += shard[level + 1] * shardMult[kind];
        used[kind]++;
        while (level < cap && exp >= cumExp(level + 1, expType)) level++;
      }
    }
    const total = shards.boost + shards.mini + shards.normal;
    const nextNeed = level >= cap ? 0 : cumExp(level + 1, expType) - exp;
    return {
      endLv: level,
      expToNext: nextNeed, // 次のレベルまでの残りEXP
      used,
      unused,
      shards: { ...shards, total },
    };
  }

  /**
   * 目標Lvまでに必要なアメの個数を、配分モードに従って算出する。
   * boostKind: 'boost' か 'mini'(どちらのブーストを使うか)
   */
  function preset({ startLv, targetLv, expType = 600, nature = "neutral", mode = "boostMax", boostKind = "boost", shardMult = DEFAULT_SHARD_MULT, startExp = 0 }) {
    const until = MODES[mode]?.until ?? Infinity;
    const target = clampLevel(targetLv, cap);
    let level = clampLevel(startLv, cap);
    let exp = cumExp(level, expType) + Math.max(0, startExp);
    const counts = { boost: 0, mini: 0, normal: 0 };
    while (level < target) {
      const kind = level < until ? boostKind : "normal";
      const gainMul = kind === "normal" ? 1 : BOOST_EXP_MULT;
      exp += candyExp(level, nature) * gainMul;
      counts[kind]++;
      while (level < cap && exp >= cumExp(level + 1, expType)) level++;
    }
    const result = simulate({ startLv, expType, nature, plan: counts, shardMult, startExp });
    return { counts, result };
  }

  /**
   * 入力した個数で目標Lvに届くか。
   * 届かない: short = あと通常アメ何個で届くか
   * 届く: surplus = 通常アメを何個減らしても届くか(余り)
   */
  function gap({ startLv, targetLv, expType = 600, nature = "neutral", plan, shardMult = DEFAULT_SHARD_MULT, startExp = 0 }) {
    const target = clampLevel(targetLv, cap);
    const normal = Math.max(0, Math.floor(plan?.normal ?? 0));
    const reaches = (n) =>
      simulate({ startLv, expType, nature, plan: { ...plan, normal: n }, shardMult, startExp }).endLv >= target;
    if (reaches(normal)) {
      let lo = 0, hi = normal; // 減らせる最大数(単調: 減らすほど届きにくい)
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (reaches(normal - mid)) lo = mid;
        else hi = mid - 1;
      }
      return { short: 0, surplus: lo };
    }
    let hi = normal + 1;
    while (!reaches(hi) && hi < 1e6) hi *= 2;
    let lo = normal;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (reaches(mid)) hi = mid;
      else lo = mid;
    }
    return { short: hi - normal, surplus: 0 };
  }

  return { cap, cumExp, candyExp, simulate, preset, gap };
}

function clampLevel(n, cap) {
  const v = Math.floor(Number(n) || 1);
  return Math.min(Math.max(v, 1), cap);
}

/**
 * リストの上から順にかけらを消費し、所持かけらで何番目まで達成できるかを返す。
 * costs: 各行の必要かけら(数値の配列)。
 * 返り値: 各行の累計・達成可否、達成できた行数(prefix)
 */
export function allocate(costs, ownedShards) {
  let cum = 0;
  let broken = false;
  let achieved = 0;
  const rows = costs.map((cost) => {
    cum += cost;
    const ok = !broken && cum <= ownedShards;
    if (ok) achieved++;
    else broken = true;
    return { cost, cum, ok };
  });
  return { rows, achieved, remaining: ownedShards - (rows.length ? rows[Math.min(achieved, rows.length) - 1]?.cum ?? 0 : 0) };
}

/** アメブーストの全体上限チェック */
export function boostTotal(rows, cap = DEFAULT_BOOST_CAP) {
  const total = rows.reduce((s, r) => s + (r.boost || 0), 0);
  return { total, cap, over: Math.max(0, total - cap) };
}

// ---------- アメの系統共有 ----------
// アメは進化系統ごと(アローラなどのリージョンフォームも同じアメ)。
// 「アメの種類」(candyType)を持つ行はそれで、空なら名前で同じ系統とみなす(末尾の「(アローラ)」などは無視)。
// どちらも空の行は、他の行と共有しない。ポケモンの名前そのものを系統の判定に使うのは、アメの種類が空のときだけ。
export const familyKey = (row) => {
  const k = String(row.candyType || row.name || "").replace(/\s*[（(].*?[）)]\s*/g, "").trim();
  return k || "#" + row.id;
};
const usedOf = (r) => (r.boost || 0) + (r.mini || 0) + (r.normal || 0);
const evoOf = (r) => (r.evo ? r.evoCost || 0 : 0);

/**
 * rows[i] が使えるアメの数。同じ系統の上の行が使う分(アメの使用+進化用)を、所持から先に差し引く。
 * 所持が未入力(null)なら制限なし(Infinity)。
 */
export function usableAt(rows, i) {
  const r = rows[i];
  if (r.owned === null || r.owned === undefined) return Infinity;
  const k = familyKey(r);
  let rem = r.owned;
  for (let j = 0; j < i; j++) if (familyKey(rows[j]) === k) rem -= usedOf(rows[j]) + evoOf(rows[j]);
  return Math.max(0, rem - evoOf(r));
}

/** ゲージ用の内訳: 所持を 同系統の上の行が使う分 / 使う / 進化用 / 残り に分ける(優先順に累積していく) */
export function candyBreakdown(rows, i) {
  const r = rows[i];
  if (r.owned === null || r.owned === undefined) return null;
  const k = familyKey(r);
  let others = 0;
  for (let j = 0; j < i; j++) if (familyKey(rows[j]) === k) others += usedOf(rows[j]) + evoOf(rows[j]);
  const used = usedOf(r);
  const evo = Math.min(evoOf(r), r.owned);
  const rest = Math.max(0, r.owned - others - used - evo);
  return { owned: r.owned, used, evo, others, rest, shared: others > 0 || rows.some((x, j) => j !== i && familyKey(x) === k) };
}

/** 同じ系統の行の所持アメをそろえる(最初に値がある行の値に)。読み込んだ古いデータ用 */
export function harmonizeOwned(rows) {
  const pool = new Map();
  for (const r of rows) {
    const k = familyKey(r);
    if (r.owned !== null && r.owned !== undefined && !pool.has(k)) pool.set(k, r.owned);
  }
  for (const r of rows) if (pool.has(familyKey(r))) r.owned = pool.get(familyKey(r));
}

// ---------- おまかせ配分 ----------
/**
 * 方針: まず「かけらが一番少なくて済む配分」(通常アメ優先。アメが足りない分だけブースト)で、
 * 上から何体が目標に届くかを決める。次に余ったかけらで、上の行から順にブーストへ置き換える(アメの節約)。
 * ブーストを使うのは boostMode の範囲(既定は Lv50 まで)だけ。アメが足りない子も範囲は超えない。
 * 届く体数は減らさない。rows は書き換えず、行ごとの { boost, mini, normal } を返す。
 */
export function autoPlan(engine, rows, { ownedShards, boostCap = DEFAULT_BOOST_CAP, boostKind = "boost", shardMult = DEFAULT_SHARD_MULT, boostMode = "boostTo50" }) {
  const memo = new Map();
  const info = (r) => {
    let v = memo.get(r);
    if (!v) {
      const args = { startLv: r.startLv, expType: r.expType, nature: r.nature, shardMult };
      // ブースト数の上限。行ごとの指定(boostUntil)があれば、全体の設定より優先する
      const own = r.boostUntil ?? null;
      const pref = own === null
        ? engine.preset({ ...args, targetLv: r.targetLv, mode: boostMode, boostKind }).counts[boostKind]
        : engine.preset({ ...args, targetLv: Math.min(own, r.targetLv), mode: "boostMax", boostKind }).counts[boostKind];
      const need = new Map(); // ブースト b 個のあとに必要な通常アメ
      const normalFor = (b) => {
        if (!need.has(b)) need.set(b, engine.gap({ ...args, targetLv: r.targetLv, plan: { [boostKind]: b, normal: 0 } }).short);
        return need.get(b);
      };
      memo.set(r, (v = { args, pref, normalFor }));
    }
    return v;
  };

  // 行 i より上の決定済みの計画を前提に、各行を決める。forced[i] があれば、その行のブースト数は固定。
  const build = (forced) => {
    const out = [];
    let boosted = 0;
    rows.forEach((r, i) => {
      const { args, pref, normalFor } = info(r);
      const avail = usableAt(rows.map((x, j) => (j < i ? { ...x, ...out[j].plan } : x)), i);
      const room = boostKind === "boost" ? Math.max(0, boostCap - boosted) : Infinity;
      const top = Math.min(pref, room, avail);
      let b = forced.get(i);
      if (b === undefined) {
        let lo = 0, hi = top; // 「アメが足りる最小のブースト数」を二分探索
        while (lo < hi) {
          const mid = Math.floor((lo + hi) / 2);
          if (mid + normalFor(mid) <= avail) hi = mid;
          else lo = mid + 1;
        }
        b = lo;
      }
      b = Math.min(b, top);
      const normal = Math.min(normalFor(b), avail - b);
      const plan = { boost: 0, mini: 0, normal };
      plan[boostKind] = b;
      boosted += plan.boost;
      const sim = engine.simulate({ ...args, plan });
      out.push({ plan, b, top, cost: sim.shards.total, reached: sim.endLv >= r.targetLv });
    });
    return out;
  };

  const forced = new Map();
  let best = build(forced);
  const reached = best.map((x) => x.reached);
  const fit = allocate(best.map((x) => x.cost), ownedShards).achieved;
  const sumFit = (list) => list.slice(0, fit).reduce((s, x) => s + x.cost, 0);
  const acceptable = (list) => sumFit(list) <= ownedShards && list.every((x, i) => x.reached || !reached[i]);

  for (let i = 0; i < fit; i++) {
    let lo = best[i].b, hi = best[i].top;
    let found = best;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const next = build(new Map(forced).set(i, mid));
      if (acceptable(next)) { lo = mid; found = next; }
      else hi = mid - 1;
    }
    best = found;
    forced.set(i, lo);
  }
  return best.map((x) => x.plan);
}
