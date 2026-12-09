// Run with: node tests/model.test.mjs   (no dependencies)
import assert from "node:assert/strict";
import {
  DEFAULTS, PAPER_PRESET, P_IN, prices, simulate, turnCalls, hStar,
  hStarPess, hStarReal, cFullCum, cWinPessCum, cWinRealCum, cFullTurn,
  cWinRealTurn, cWinPessTurn, retrievesOn, workedExample, usd, savedLabel, fmtTok,
} from "../assets/model.js";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
const close = (a, b, rel = 1e-9, msg = "") =>
  assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b)), `${msg} ${a} ≠ ${b}`);
const pct = (x) => `${(x * 100).toFixed(2)}%`;
const money = (x) => `$${x.toFixed(4)}`;

// ---------------------------------------------------------------------------
console.log("\nPaper breakeven table (U = 0)");
const table = [
  ["Grok 4×, W = 3,000, pessimistic", 4, 3000, "pess", ["12,000", "12,000", "12,000"]],
  ["Grok 4×, W = 3,000, realistic", 4, 3000, "real", ["12,000", "5,250", "3,818"]],
  ["Grok 4×, W = 8,000, pessimistic", 4, 8000, "pess", ["32,000", "32,000", "32,000"]],
  ["Grok 4×, W = 8,000, realistic", 4, 8000, "real", ["32,000", "14,000", "10,182"]],
  ["10× discount, W = 3,000, pessimistic", 10, 3000, "pess", ["30,000", "30,000", "30,000"]],
  ["10× discount, W = 3,000, realistic", 10, 3000, "real", ["30,000", "9,750", "5,455"]],
  ["10× discount, W = 8,000, pessimistic", 10, 8000, "pess", ["80,000", "80,000", "80,000"]],
  ["10× discount, W = 8,000, realistic", 10, 8000, "real", ["80,000", "26,000", "14,545"]],
];
for (const [label, r, W, v, expected] of table) {
  test(label, () => {
    [0, 3, 10].forEach((k, idx) => {
      const h = v === "pess" ? hStarPess(W, 0, r) : hStarReal(W, 0, r, k);
      assert.equal(fmtTok(h), expected[idx], `k=${k}`);
      // the generic hStar() must agree for a warm baseline
      const variant = v === "pess" ? "pessimistic" : "realistic";
      close(hStar({ W, U: 0, r, k, variant, baselineCache: "warm" }), h);
    });
  });
}

test("worked-example widget reproduces the same H* values", () => {
  const ex = workedExample({ price: "grok", winKey: "8k", variant: "real", kKey: "3" });
  assert.equal(fmtTok(ex.Hstar), "14,000");
  assert.equal(fmtTok(workedExample({ price: "x10", winKey: "3k", variant: "real", kKey: "10" }).Hstar), "5,455");
  assert.equal(fmtTok(workedExample({ price: "x10", winKey: "8k", variant: "pess", kKey: "0" }).Hstar), "80,000");
  // 10k row, grok, 8k, k=3, realistic: full = 4·10000·0.5/1e6 = $0.020; win = 8000·(2+1.5)/1e6 = $0.028
  assert.equal(usd(ex.rows[0].full), "$0.020");
  assert.equal(usd(ex.rows[0].win), "$0.028");
  assert.equal(savedLabel(ex.rows[0].saved), "40% more");
  assert.equal(savedLabel(ex.rows[3].saved), "93% less");
});

// ---------------------------------------------------------------------------
console.log("\nPaper preset");
const paper = simulate(PAPER_PRESET);
test("H* = 14,000", () => assert.equal(paper.hStar, 14000));
test("per-turn crossover at turn 48 (H = 14,100 > 14,000)", () => {
  assert.equal(paper.crossover, 48);
  assert.equal(paper.turns[47].H, 14100);
  assert.equal(paper.turns[46].H, 13800);
});
test("eviction starts at turn 28 (H = 8,100 > W)", () => assert.equal(paper.evictStart, 28));
test("baseline tokens = 23.88M, window ≈ 5.96M", () => {
  assert.equal(paper.totals.baseTok, 23_880_000);
  assert.equal(paper.totals.winTok, 5_957_200);
});
test("tokens saved ≈ 75%, $ saved ≈ 58%", () => {
  assert.ok(Math.abs(paper.totals.tokSaved - 0.75) < 0.005, pct(paper.totals.tokSaved));
  assert.ok(Math.abs(paper.totals.costSaved - 0.58) < 0.005, pct(paper.totals.costSaved));
});
test("paper text: no tools → crossover about turn 108", () => {
  const s = simulate({ ...PAPER_PRESET, k: 0 });
  assert.equal(s.hStar, 32000);
  assert.equal(s.crossover, 108);
});

// ---------------------------------------------------------------------------
console.log("\nClosed forms (7)–(9) vs simulation, U = 0, f = 0");
for (const variant of ["realistic", "pessimistic"]) {
  for (const k of [0, 3, 10]) {
    for (const r of [4, 10]) {
      test(`${variant}, k=${k}, r=${r}`, () => {
        const p = { ...PAPER_PRESET, variant, k, r, n: 300, t: 250, W: 6000 };
        const s = simulate(p);
        const { pIn, pCached } = prices(r);
        // (7): the baseline matches exactly at every n
        for (const n of [1, 2, 10, 150, 300]) close(s.turns[n - 1].cum.bCost, cFullCum(n, p.t, k, pCached), 1e-12, `(7) n=${n}`);
        // (8)/(9) charge the window on every turn; the simulation is identical
        // to the baseline until eviction starts at turn m, then pays the
        // window formula on each of the remaining n−m turns.
        const m = s.evictStart - 1;
        const perTurn = variant === "pessimistic"
          ? cWinPessCum(1, p.W, 0, k, pIn) : cWinRealCum(1, p.W, 0, k, pIn, pCached);
        for (const n of [m + 1, 150, 300]) {
          const closed = variant === "pessimistic" ? cWinPessCum(n - m, p.W, 0, k, pIn) : cWinRealCum(n - m, p.W, 0, k, pIn, pCached);
          close(s.turns[n - 1].cum.wCost, cFullCum(m, p.t, k, pCached) + closed, 1e-12, `(8/9) n=${n}`);
        }
        close(perTurn, variant === "pessimistic" ? cWinPessTurn(p.W, 0, k, pIn) : cWinRealTurn(p.W, 0, k, pIn, pCached));
        // tokens: window side = (1+k)·W per evicting turn
        assert.equal(s.totals.winTok, (1 + k) * p.t * m * (m - 1) / 2 + (p.n - m) * (1 + k) * p.W);
      });
    }
  }
}

// ---------------------------------------------------------------------------
console.log("\nInvariants");
const variants = [];
for (const variant of ["realistic", "pessimistic"])
  for (const baselineCache of ["warm", "cold"])
    for (const f of [0, 0.2, 1])
      variants.push({ ...DEFAULTS, variant, baselineCache, f });

test("before eviction the window side is identical to the baseline", () => {
  for (const p of variants) {
    const s = simulate(p);
    for (const tr of s.turns) {
      if (tr.evicting) break;
      assert.equal(tr.win.tok, tr.base.tok);
      close(tr.win.cost, tr.base.cost);
    }
  }
});
test("per-call window tokens never exceed W+U+R, baseline per call = H", () => {
  for (const p of variants) {
    for (const ev of simulate(p).events) {
      assert.ok(ev.win.tok <= Math.max(ev.H, p.W + p.U + p.R));
      if (ev.base) assert.equal(ev.base.tok, ev.H);
      assert.equal(ev.win.fresh + ev.win.cached, ev.win.tok);
    }
  }
});
test("retrieval turn: 2+k calls, tokens (2+k)(W+U) + (1+k)R, baseline idle on one call", () => {
  const p = { ...DEFAULTS, f: 1 };
  const tc = turnCalls(100, p);
  assert.ok(tc.retrieval);
  assert.equal(tc.calls.length, 2 + p.k);
  const tok = tc.calls.reduce((a, c) => a + c.win.tok, 0);
  assert.equal(tok, (2 + p.k) * (p.W + p.U) + (1 + p.k) * p.R);
  assert.equal(tc.calls.filter((c) => c.base === null).length, 1);
  // realistic cost
  const { pIn, pCached } = prices(p.r);
  const ctx = p.W + p.U;
  const expected = ctx * pIn + (ctx * pCached + p.R * pIn) + p.k * (ctx + p.R) * pCached;
  close(tc.calls.reduce((a, c) => a + c.win.cost, 0), expected);
  // pessimistic: all fresh
  const tp = turnCalls(100, { ...p, variant: "pessimistic" });
  close(tp.calls.reduce((a, c) => a + c.win.cost, 0), tok * pIn);
});
test("retrieval schedule hits rate f exactly over 100 turns", () => {
  for (const f of [0.05, 0.1, 0.2, 0.25, 0.3, 0.5, 0.7, 1]) {
    let c = 0;
    for (let i = 1; i <= 100; i++) if (retrievesOn(i, f)) c++;
    assert.equal(c, Math.round(100 * f), `f=${f}`);
  }
});
test("cold baseline: call 0 pays p_in on H, the other k calls cached", () => {
  const p = { ...DEFAULTS, baselineCache: "cold" };
  const tc = turnCalls(151, p); // 151 is not a retrieval turn at f = 0.2
  const { pIn, pCached } = prices(p.r);
  const H = tc.H;
  close(tc.calls[0].base.cost, H * pIn);
  close(tc.calls[1].base.cost, H * pCached);
});
test("cold baseline H*: realistic = W+U; the simulated crossover is the first turn with H > W+U", () => {
  const p = { ...DEFAULTS, baselineCache: "cold" };
  const s = simulate(p);
  assert.equal(s.hStar, p.W + p.U);
  assert.equal(s.crossover, Math.floor((p.W + p.U) / p.t) + 2);
});
test("cumulative sums are monotone and prefix sums are consistent", () => {
  for (const p of variants) {
    const s = simulate(p);
    let prev = s.events[0].cumBefore;
    for (const ev of s.events) {
      assert.deepEqual(ev.cumBefore, prev);
      assert.ok(ev.cumAfter.bTok >= ev.cumBefore.bTok && ev.cumAfter.wTok >= ev.cumBefore.wTok);
      prev = ev.cumAfter;
    }
    assert.equal(prev.bTok, s.totals.baseTok);
    assert.equal(prev.wTok, s.totals.winTok);
  }
});
test("crossover agrees with H* (warm baseline, no U)", () => {
  for (const variant of ["realistic", "pessimistic"]) for (const k of [0, 1, 3, 7]) {
    const p = { ...PAPER_PRESET, variant, k, n: 400 };
    const s = simulate(p);
    const expectTurn = Math.floor(s.hStar / p.t) + 2; // first i with t(i−1) > H*
    assert.equal(s.crossover, Math.max(expectTurn, s.evictStart), `${variant} k=${k}`);
  }
});
test("breakeven is never before the per-turn crossover (warm, f = 0)", () => {
  const s = simulate({ ...DEFAULTS, f: 0 });
  assert.ok(s.breakeven >= s.crossover);
});

// ---------------------------------------------------------------------------
function report(label, s) {
  const T = s.totals;
  console.log(`\n${label}`);
  console.log(`  params        ${JSON.stringify(s.params)}`);
  console.log(`  tokens        baseline ${fmtTok(T.baseTok)}  window ${fmtTok(T.winTok)}  saved ${pct(T.tokSaved)}`);
  console.log(`  cost          baseline ${money(T.baseCost)}  window ${money(T.winCost)}  saved ${pct(T.costSaved)}`);
  console.log(`  H*            ${fmtTok(s.hStar)} tokens`);
  console.log(`  eviction from turn ${s.evictStart}, per-turn crossover turn ${s.crossover}, cumulative breakeven turn ${s.breakeven}, retrieval turns ${s.retrievals}`);
}
report("Paper preset", paper);
report("Defaults", simulate(DEFAULTS));
report("Defaults, pessimistic", simulate({ ...DEFAULTS, variant: "pessimistic" }));
report("Defaults, cold baseline", simulate({ ...DEFAULTS, baselineCache: "cold" }));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
