// Rolling context manager — token / cost model.
// Pure ES module: no DOM, importable from node and the browser.
//
// Only the context REREAD is counted. The stable system prefix S, the new
// user message, tool-call / tool-result tokens and output are paid equally
// by both designs and are omitted.

/** Uncached input price, $ per token (grok-4.7 list, $2.00 / 1M, read 4 Dec 2026). */
export const P_IN = 2 / 1e6;

export const DEFAULTS = Object.freeze({
  n: 200,          // user turns
  t: 300,          // tokens added to history per user turn
  W: 8000,         // window size, tokens
  k: 3,            // tool calls per user turn
  r: 4,            // cache discount ratio p_in / p_cached
  U: 400,          // pinned context files (goal, constraints, decisions), tokens; constant average
  f: 0.2,          // share of evicting turns that call search_history
  R: 500,          // retrieved snippet tokens
  variant: "realistic",   // "realistic" | "pessimistic"
  baselineCache: "warm",  // "warm" | "cold"
});

export const PAPER_PRESET = Object.freeze({
  ...DEFAULTS, U: 0, f: 0, R: 0, W: 8000, t: 300, k: 3, r: 4,
  variant: "realistic", baselineCache: "warm", n: 200,
});

export const RANGES = Object.freeze({
  n: { min: 20, max: 400, step: 1 },
  t: { min: 100, max: 2000, step: 50 },
  W: { min: 1000, max: 32000, step: 500 },
  k: { min: 0, max: 12, step: 1 },
  r: { min: 2, max: 20, step: 0.5 },
  U: { min: 0, max: 4000, step: 100 },
  f: { min: 0, max: 1, step: 0.05 },
  R: { min: 0, max: 3000, step: 50 },
});

export const prices = (r) => ({ pIn: P_IN, pCached: P_IN / r });

/** History before turn i (1-based). */
export const historyAt = (i, t) => t * (i - 1);

/** Deterministic retrieval schedule with rate f: true on turn i iff floor(i·f) > floor((i−1)·f). */
export function retrievesOn(i, f) {
  const eps = 1e-9; // guards 0.1·3 = 0.30000000000000004 style drift
  return Math.floor(i * f + eps) > Math.floor((i - 1) * f + eps);
}

// ---------------------------------------------------------------------------
// Closed forms from the paper

/** (2) per-turn full history, warm. */
export const cFullTurn = (H, k, pCached) => (1 + k) * H * pCached;
/** (3) per-turn window, pessimistic. */
export const cWinPessTurn = (W, U, k, pIn) => (1 + k) * (W + U) * pIn;
/** (4) per-turn window, realistic. */
export const cWinRealTurn = (W, U, k, pIn, pCached) => (W + U) * pIn + k * (W + U) * pCached;
/** (5) */
export const hStarPess = (W, U, r) => (W + U) * r;
/** (6) */
export const hStarReal = (W, U, r, k) => ((W + U) * (r + k)) / (1 + k);
/** (7) cumulative full history over n turns. */
export const cFullCum = (n, t, k, pCached) => pCached * (1 + k) * t * (n * (n - 1)) / 2;
/** (8) cumulative window, pessimistic (window sent on every turn). */
export const cWinPessCum = (n, W, U, k, pIn) => n * (1 + k) * (W + U) * pIn;
/** (9) cumulative window, realistic (window sent on every turn). */
export const cWinRealCum = (n, W, U, k, pIn, pCached) => n * (W + U) * (pIn + k * pCached);

/**
 * Breakeven history H* for the given parameters.
 * Warm baseline: (6) realistic, (5) pessimistic.
 * Cold baseline (first call each turn pays p_in on H):
 *   realistic: H* = W+U exactly (same call pattern, so the window wins as soon as it evicts);
 *   pessimistic: H·p_in + k·H·p_cached = (1+k)(W+U)·p_in  →  H* = (W+U)(1+k)r/(r+k).
 */
export function hStar(p) {
  const { W, U, r, k, variant, baselineCache } = p;
  if (baselineCache === "cold") {
    return variant === "pessimistic" ? ((W + U) * (1 + k) * r) / (r + k) : W + U;
  }
  return variant === "pessimistic" ? hStarPess(W, U, r) : hStarReal(W, U, r, k);
}

// ---------------------------------------------------------------------------
// Per-turn simulation

/**
 * Model calls for one user turn. Each call: { tok, cost, fresh, cached } for
 * base and win (fresh/cached are token counts), plus flags.
 * The baseline is idle (null) on the extra call a retrieval turn costs.
 */
export function turnCalls(i, p) {
  const { t, W, k, U, R, f, variant, baselineCache } = p;
  const { pIn, pCached } = prices(p.r);
  const H = historyAt(i, t);
  const pess = variant === "pessimistic";

  const baseCall = (j) => {
    const fresh = baselineCache === "cold" && j === 0 ? H : 0;
    const cached = H - fresh;
    return { tok: H, fresh, cached, cost: fresh * pIn + cached * pCached };
  };
  const winCall = (fresh, cached) => {
    if (pess) { fresh += cached; cached = 0; }
    return { tok: fresh + cached, fresh, cached, cost: fresh * pIn + cached * pCached };
  };

  const calls = [];
  const evicting = H > W;
  if (!evicting) {
    // Still inside the window: identical to the baseline, U not sent yet.
    for (let j = 0; j <= k; j++) {
      const b = baseCall(j);
      calls.push({ base: b, win: { ...b }, ctx: H, R: 0, role: j === 0 ? "user" : "tool" });
    }
    return { i, H, evicting, retrieval: false, calls };
  }

  const ctx = W + U;
  const retrieval = R > 0 && f > 0 ? retrievesOn(i, f) : false;
  if (!retrieval) {
    calls.push({ base: baseCall(0), win: winCall(ctx, 0), ctx, R: 0, role: "user" });
    for (let j = 1; j <= k; j++) {
      calls.push({ base: baseCall(j), win: winCall(0, ctx), ctx, R: 0, role: "tool" });
    }
  } else {
    // call 0: model reads W+U fresh and decides to search
    calls.push({ base: baseCall(0), win: winCall(ctx, 0), ctx, R: 0, role: "search" });
    // call 1: W+U cached + R fresh; the baseline has everything already
    calls.push({ base: null, win: winCall(R, ctx), ctx, R, role: "retrieved" });
    // calls 2..k+1: W+U+R cached
    for (let j = 1; j <= k; j++) {
      calls.push({ base: baseCall(j), win: winCall(0, ctx + R), ctx, R, role: "tool" });
    }
  }
  return { i, H, evicting, retrieval, calls };
}

/** Cost of an evicting, non-retrieval window turn (used for the per-turn crossover). */
export function windowTurnCostPlain(p) {
  const { pIn, pCached } = prices(p.r);
  return p.variant === "pessimistic"
    ? cWinPessTurn(p.W, p.U, p.k, pIn)
    : cWinRealTurn(p.W, p.U, p.k, pIn, pCached);
}

export function baselineTurnCost(i, p) {
  const { pIn, pCached } = prices(p.r);
  const H = historyAt(i, p.t);
  return p.baselineCache === "cold" ? H * pIn + p.k * H * pCached : cFullTurn(H, p.k, pCached);
}

/**
 * Full simulation.
 * Returns per-turn records with cumulative sums, a flat event list (one per
 * window-side model call) with prefix sums, and the derived numbers.
 */
export function simulate(params = {}) {
  const p = { ...DEFAULTS, ...params };
  const turns = [];
  const events = [];
  let bTok = 0, bCost = 0, wTok = 0, wCost = 0;
  let evictStart = null, crossover = null, breakeven = null;
  const winPlain = windowTurnCostPlain(p);

  for (let i = 1; i <= p.n; i++) {
    const tc = turnCalls(i, p);
    const firstEvent = events.length;
    let tb = { tok: 0, cost: 0 }, tw = { tok: 0, cost: 0 };
    tc.calls.forEach((c, j) => {
      const ev = {
        index: events.length, turn: i, call: j, calls: tc.calls.length,
        H: tc.H, evicting: tc.evicting, retrieval: tc.retrieval, role: c.role,
        ctx: c.ctx, R: c.R, base: c.base, win: c.win,
        cumBefore: { bTok, bCost, wTok, wCost },
      };
      if (c.base) { bTok += c.base.tok; bCost += c.base.cost; tb.tok += c.base.tok; tb.cost += c.base.cost; }
      wTok += c.win.tok; wCost += c.win.cost; tw.tok += c.win.tok; tw.cost += c.win.cost;
      ev.cumAfter = { bTok, bCost, wTok, wCost };
      events.push(ev);
    });
    if (tc.evicting && evictStart === null) evictStart = i;
    if (tc.evicting && crossover === null && winPlain < baselineTurnCost(i, p)) crossover = i;
    if (evictStart !== null && breakeven === null && wCost <= bCost + 1e-15) breakeven = i;
    turns.push({
      i, H: tc.H, evicting: tc.evicting, retrieval: tc.retrieval,
      firstEvent, lastEvent: events.length - 1,
      base: tb, win: tw, cum: { bTok, bCost, wTok, wCost },
    });
  }

  const totals = {
    baseTok: bTok, winTok: wTok, baseCost: bCost, winCost: wCost,
    tokSaved: bTok ? (bTok - wTok) / bTok : 0,
    costSaved: bCost ? (bCost - wCost) / bCost : 0,
  };
  return {
    params: p, turns, events, totals,
    hStar: hStar(p), evictStart, crossover, breakeven,
    retrievals: turns.filter((x) => x.retrieval).length,
    scaleTokens: Math.max(historyAt(p.n, p.t), p.W + p.U + p.R),
  };
}

// ---------------------------------------------------------------------------
// The paper's "Worked examples" widget — same formulas as its useMemo.

export function workedExample({ price = "grok", winKey = "8k", variant = "real", kKey = "3" } = {}) {
  const pIn = 2;
  const pCached = price === "grok" ? 0.5 : 0.2;
  const W = winKey === "3k" ? 3000 : 8000;
  const k = kKey === "0" ? 0 : kKey === "3" ? 3 : 10;
  const Hstar = variant === "pess" ? (W * pIn) / pCached : (W * (pIn + k * pCached)) / ((1 + k) * pCached);
  const histories = [10000, 50000, 100000, 200000];
  const rows = histories.map((H) => {
    const full = ((1 + k) * H * pCached) / 1e6;
    const win = variant === "pess" ? ((1 + k) * W * pIn) / 1e6 : (W * (pIn + k * pCached)) / 1e6;
    const saved = full === 0 ? 0 : (full - win) / full;
    return { H, full, win, saved };
  });
  const hs = [0, 25, 50, 75, 100, 125, 150, 175, 200];
  const hLabels = ["0", "", "50k", "", "100k", "", "150k", "", "200k"];
  const fullLine = hs.map((h) => ((1 + k) * h * 1000 * pCached) / 1e6);
  const winVal = variant === "pess" ? ((1 + k) * W * pIn) / 1e6 : (W * (pIn + k * pCached)) / 1e6;
  const ceiling = Math.max(fullLine[fullLine.length - 1], winVal) * 1.15;
  return { pIn, pCached, W, k, Hstar, rows, hs, hLabels, fullLine, winVal, ceiling };
}

// ---------------------------------------------------------------------------
// Formatting helpers shared by the page and the tests.

export function usd(x) {
  if (x >= 1) return `$${x.toFixed(2)}`;
  if (x >= 0.01) return `$${x.toFixed(3)}`;
  return `$${x.toFixed(4)}`;
}

export function savedLabel(s) {
  if (Math.abs(s) < 0.005) return "about even";
  if (s >= 0) return `${(s * 100).toFixed(0)}% less`;
  const ratio = 1 - s;
  if (ratio >= 2) return `${ratio.toFixed(1)}× the cost`;
  return `${((-s) * 100).toFixed(0)}% more`;
}

export const fmtTok = (n) => Math.round(n).toLocaleString("en-US");

/** Compact token count: 950, 14.1k, 23.88M. */
export function fmtShort(n) {
  const a = Math.abs(n);
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e8 ? 0 : 2)}M`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(2)}k`;
  return `${Math.round(n)}`;
}
