// Rolling context manager — animated visualisation (canvas).
// Renders the event stream produced by model.js. Two mounts:
//   mountHero(el)  compact, auto-playing, loops
//   mountFull(el)  full controls, counters, cumulative chart
import { simulate, DEFAULTS, PAPER_PRESET, RANGES, fmtShort, fmtTok } from "./model.js";

const TURNS_PER_SEC = 0.625;            // at 1×; 4× plays 200 turns in ~80 s
const SPEEDS = [0.5, 1, 2, 4, 8, 16, 32];
const QUERIES = [
  "deploy region we agreed on", "user's preferred date format", "error from the first migration",
  "budget cap for the trial", "name of the staging bucket", "why we dropped option B",
  "original acceptance criteria", "the customer's timezone", "API version pinned earlier",
  "the exact wording of rule 3", "test command that worked", "first draft of the intro",
];

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
const easeOut = (x) => 1 - (1 - x) ** 3;
const lerp = (a, b, x) => a + (b - a) * x;
const pctTxt = (x) => `${(x * 100).toFixed(1)}%`;
/** Short label form: 8000 → "8k", 8500 → "8.5k", 500 → "500". */
const tokLabel = (v) => (v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${v}`);
const money = (x) => (x >= 100 ? `$${x.toFixed(0)}` : x >= 1 ? `$${x.toFixed(2)}` : `$${x.toFixed(3)}`);
const hashTurn = (i) => (Math.imul(i + 17, 2654435761) >>> 0);
const now = () => performance.now() / 1000;

// Media mode (?media=1): a zoomed, label-light rendering used for the share clips
// and the link-preview image (see media/). Off by default; the site is unchanged.
// Layout pages may tune it before this module loads via window.RCM_MEDIA.
const MEDIA = (() => { try { return new URLSearchParams(location.search).get("media") === "1"; } catch { return false; } })();
const MOPT = MEDIA ? { zoom: 1.7, chartZoom: 1.6, chartH: 140, gridH: 30, barH: 24, tileH: 26, gap: 14, ...(globalThis.RCM_MEDIA || {}) } : null;

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
}

function readColors(node) {
  const cs = getComputedStyle(node);
  const v = (n) => cs.getPropertyValue(n).trim();
  return {
    cached: v("--v-cached"), fresh: v("--v-fresh"), archive: v("--v-archive"), pin: v("--v-pin"),
    base: v("--v-base"), win: v("--v-win"), on: v("--v-on"), sweep: v("--v-sweep"),
    surface: v("--surface"), surface2: v("--surface-2"), border: v("--border"),
    ink: v("--ink"), ink2: v("--ink-2"), muted: v("--muted"),
    font: cs.fontFamily || "system-ui, sans-serif",
  };
}

function rrect(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else {
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
}

// ---------------------------------------------------------------------------
// Pinned context files: a cosmetic, deterministic pin / unpin schedule.
// The token model keeps U constant (an average); these events only animate.

const NOTE_FILES = ["schema-notes.md", "api-limits.md", "open-bugs.md", "test-plan.md", "vendor-quote.md", "perf-budget.md"];
const USER_FILES = ["deadline.md", "style-guide.md", "budget.md", "glossary.md"];

export function pinTimeline(n) {
  const ev = [
    { turn: 1, actor: "user", action: "pin", file: "goal.md" },
    { turn: 1, actor: "user", action: "pin", file: "constraints.md" },
    { turn: 5, actor: "agent", action: "pin", file: "decisions.md" },
  ];
  for (let c = 0, b = 0; b <= n; c++, b += 48) {
    const note = NOTE_FILES[c % NOTE_FILES.length], uf = USER_FILES[c % USER_FILES.length];
    ev.push({ turn: b + 14, actor: "agent", action: "update", file: "decisions.md" });
    ev.push({ turn: b + 20, actor: "agent", action: "pin", file: note });
    if (c % 2) ev.push({ turn: b + 26, actor: "user", action: "update", file: "constraints.md" });
    ev.push({ turn: b + 30, actor: "user", action: "pin", file: uf });
    ev.push({ turn: b + 38, actor: "agent", action: "update", file: "decisions.md" });
    ev.push({ turn: b + 44, actor: "agent", action: "unpin", file: note, stale: true });
    ev.push({ turn: b + 56, actor: "user", action: "unpin", file: uf });
  }
  const events = ev.filter((x) => x.turn <= n);
  const byTurn = new Map();
  for (const x of events) (byTurn.get(x.turn) || byTurn.set(x.turn, []).get(x.turn)).push(x);
  const stateAt = [[]], unpinnedAt = [0];
  let cur = [], gone = 0;
  for (let i = 1; i <= n; i++) {
    for (const x of byTurn.get(i) || []) {
      if (x.action === "pin") cur = [...cur, { file: x.file, by: x.actor }];
      else if (x.action === "unpin") { cur = cur.filter((f) => f.file !== x.file); gone++; }
    }
    stateAt.push(cur); unpinnedAt.push(gone);
  }
  return { n, events, byTurn, stateAt, unpinnedAt };
}

const badgeText = (list) => {
  const x = list[0];
  const files = list.filter((y) => y.actor === x.actor && y.action === x.action).map((y) => y.file).join(" + ");
  if (x.action === "pin") return `${x.actor} pinned ${files}`;
  if (x.action === "update") return `${x.actor} updated ${files}`;
  return `${x.actor} unpinned ${x.stale ? "stale " : ""}${files} → evicted to history`;
};

/** Small glyphs: a person for the user, a robot head for the agent, a push-pin. */
function iconUser(g, x, y, s, color) {
  g.fillStyle = color;
  g.beginPath(); g.arc(x, y - s * 0.22, s * 0.24, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(x, y + s * 0.5, s * 0.46, Math.PI * 1.08, Math.PI * 1.92); g.closePath(); g.fill();
}
function iconAgent(g, x, y, s, color, bg) {
  g.fillStyle = color;
  rrect(g, x - s * 0.42, y - s * 0.28, s * 0.84, s * 0.62, s * 0.16); g.fill();
  g.fillRect(x - s * 0.04, y - s * 0.48, s * 0.08, s * 0.2);
  g.beginPath(); g.arc(x, y - s * 0.5, s * 0.08, 0, Math.PI * 2); g.fill();
  g.fillStyle = bg;
  g.beginPath(); g.arc(x - s * 0.17, y + 0.02 * s, s * 0.08, 0, Math.PI * 2); g.arc(x + s * 0.17, y + 0.02 * s, s * 0.08, 0, Math.PI * 2); g.fill();
}
function iconPin(g, x, y, s, color, crossed = false) {
  g.save(); g.translate(x, y); g.rotate(Math.PI / 5);
  g.fillStyle = color; g.strokeStyle = color; g.lineWidth = Math.max(1, s * 0.12); g.lineCap = "round";
  g.beginPath(); g.arc(0, -s * 0.22, s * 0.24, 0, Math.PI * 2); g.fill();
  g.fillRect(-s * 0.3, -s * 0.04, s * 0.6, s * 0.1);
  g.beginPath(); g.moveTo(0, 0); g.lineTo(0, s * 0.5); g.stroke();
  g.restore();
  if (crossed) {
    g.strokeStyle = color; g.lineWidth = Math.max(1.2, s * 0.12);
    g.beginPath(); g.moveTo(x - s * 0.45, y + s * 0.45); g.lineTo(x + s * 0.45, y - s * 0.45); g.stroke();
  }
}

// ---------------------------------------------------------------------------
// Player: position in the event stream, as (event index, progress 0..1).

class Player {
  constructor(params, speed = 4) {
    this.speed = speed;
    this.ev = 0; this.prog = 0; this.playing = false;
    this.onEventStart = null; this.onEnd = null;
    this.setParams(params);
  }
  setParams(params) {
    const prev = this.sim && this.event;
    this.sim = simulate(params);
    if (prev) {
      const tr = this.sim.turns[Math.min(prev.turn, this.sim.params.n) - 1];
      this.ev = Math.min(tr.firstEvent + prev.call, tr.lastEvent);
    } else this.ev = 0;
  }
  get event() { return this.sim.events[this.ev]; }
  get atEnd() { return this.ev === this.sim.events.length - 1 && this.prog >= 1; }
  eventDur(e = this.event) { return 1 / (TURNS_PER_SEC * this.speed) / e.calls; }
  advance(dt) {
    let guard = 0;
    while (dt > 0 && this.playing && guard++ < 5000) {
      const dur = this.eventDur();
      const remain = (1 - this.prog) * dur;
      if (dt < remain) { this.prog += dt / dur; dt = 0; break; }
      dt -= remain;
      if (this.ev >= this.sim.events.length - 1) {
        this.prog = 1; this.playing = false; this.onEnd?.(); break;
      }
      this.ev++; this.prog = 0;
      this.onEventStart?.(this.event, dt < this.eventDur());
    }
  }
  step(dir) {
    this.playing = false;
    if (dir > 0) {
      if (this.prog < 1) this.prog = 1;
      else if (this.ev < this.sim.events.length - 1) { this.ev++; this.prog = 1; this.onEventStart?.(this.event, true); }
    } else if (this.ev > 0) { this.ev--; this.prog = 1; }
    else this.prog = 0;
  }
  jumpToTurn(i) {
    const tr = this.sim.turns[clamp(i, 1, this.sim.params.n) - 1];
    this.ev = tr.lastEvent; this.prog = 1;
  }
  reset() { this.ev = 0; this.prog = 0; this.playing = false; }
  /** Cumulative counters, interpolated within the current call. */
  cum() {
    const e = this.event, a = e.cumBefore, b = e.cumAfter, x = this.prog;
    return { bTok: lerp(a.bTok, b.bTok, x), wTok: lerp(a.wTok, b.wTok, x), bCost: lerp(a.bCost, b.bCost, x), wCost: lerp(a.wCost, b.wCost, x) };
  }
  /** Fractional turn position for the chart cursor (0..n). */
  turnPos() { const e = this.event; return e.turn - 1 + (e.call + this.prog) / e.calls; }
}

// ---------------------------------------------------------------------------
// Lanes scene

class LaneScene {
  constructor(canvas, player, { compact = false } = {}) {
    this.canvas = canvas; this.g = canvas.getContext("2d");
    this.player = player; this.compact = compact;
    this.media = MEDIA && !compact; this.zoom = this.media ? MOPT.zoom : 1;
    this.flights = []; this.landings = [];
    this.badges = []; this.pops = []; this.fileFlights = [];
    this.tileX = new Map(); this.pins = null; this.lastDraw = now();
    this.w = 0; this.h = 0;
  }
  get pinPlan() {
    const n = this.player.sim.params.n;
    if (!this.pins || this.pins.n !== n) this.pins = pinTimeline(n);
    return this.pins;
  }
  resize(w) { this.w = w / this.zoom; this.setHeight(this.neededHeight()); }
  setHeight(h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3), z = this.zoom;
    this.h = h;
    this.canvas.style.height = `${h * z}px`;
    this.canvas.width = Math.round(this.w * z * dpr); this.canvas.height = Math.round(h * z * dpr);
    this.g.setTransform(dpr * z, 0, 0, dpr * z, 0, 0);
    if (this.media) {
      // lane centres in CSS px, for the layout page's HTML labels
      const L = this.layout(), AG = this.archGeom(L);
      this.canvas.dataset.rows = JSON.stringify({
        full: (L.yA + L.barH / 2) * z, pinned: (L.yS + L.tileH / 2) * z, window: (L.yB + L.barH / 2) * z,
        history: (L.yArch + AG.archH / 2) * z, height: h * z,
      });
      this.canvas.dispatchEvent(new CustomEvent("mediarows", { bubbles: true }));
    }
  }
  /** The canvas height follows its content: the archive is sized to the session's dots. */
  neededHeight() {
    const L = this.layout();
    return Math.ceil(L.yArch + this.archGeom(L).archH + 4);
  }
  /** Dot grid for the embedded history: as large as possible, capped in height. */
  archGeom(L) {
    const p = this.player.sim.params;
    const maxDots = Math.max(1, Math.ceil((this.player.sim.scaleTokens - p.W) / p.t));
    const gw = L.bw - 24;
    const maxGridH = this.media ? MOPT.gridH : this.compact ? 60 : L.bw < 500 ? 100 : 150;
    let s = this.compact ? 13 : 16;
    let cols = Math.max(1, Math.floor(gw / s));
    while (Math.ceil(maxDots / cols) * s > maxGridH && s > 4) { s -= 0.25; cols = Math.max(1, Math.floor(gw / s)); }
    const rows = Math.ceil(maxDots / cols);
    const gridH = Math.max(rows * s, this.compact ? 22 : 30);
    // the pin/unpin badge lives in the archive when the shelf is narrow: one or two lines
    let badgeRow = 0;
    if (!L.wideShelf) {
      const fsB = (this.compact || this.w < 480 ? 11 : 12) - 1;
      this.g.font = `600 ${fsB}px system-ui, sans-serif`;
      const longest = Math.max(0, ...[...this.pinPlan.byTurn.values()].map((l) => this.g.measureText(badgeText(l)).width));
      badgeRow = longest + 52 <= L.bw - 16 ? 32 : 42;
    }
    const hdr = this.media ? 8 : 30;
    return { maxDots, s, cols, rows, gridH, badgeRow, hdr, archH: hdr + gridH + 8 + badgeRow };
  }
  /** Called when a new call starts; spawns eviction flights. */
  eventStarted(e, visible) {
    const p = this.player.sim.params;
    if (!visible || e.call !== 0) return;
    const turnDur = this.player.eventDur(e) * e.calls;
    const pinEvents = this.pinPlan.byTurn.get(e.turn);
    if (pinEvents) {
      const t0 = now();
      this.badges = [{ t0, dur: Math.max(2.2, turnDur), list: pinEvents, turn: e.turn }];
      if (!reducedMotion()) {
        for (const x of pinEvents) {
          if (x.action === "unpin") {
            const fromX = this.tileX.get(x.file);
            if (fromX != null) this.fileFlights.push({ t0, dur: 0.9, file: x.file, by: x.actor, fromX });
          } else this.pops.push({ t0, file: x.file, kind: x.action });
        }
        if (this.fileFlights.length > 4) this.fileFlights.shift();
        if (this.pops.length > 6) this.pops.shift();
      }
    }
    if (reducedMotion() || !e.evicting) return;
    const prevH = Math.max(0, e.H - p.t);
    const chunk = Math.min(p.t, e.H - Math.max(p.W, prevH));
    if (chunk <= 0) return;
    const dot = Math.ceil((e.H - p.W) / p.t) - 1;
    this.flights.push({ t0: now(), dur: clamp(turnDur * 0.75, 0.3, 0.95), chunk, dot, off: prevH > p.W ? 0 : (prevH - p.W) });
    if (this.flights.length > 14) this.flights.shift();
  }
  clearFx() { this.flights = []; this.landings = []; this.badges = []; this.pops = []; this.fileFlights = []; }
  get busy() {
    return this.flights.length > 0 || this.landings.length > 0 || this.badges.length > 0 || this.pops.length > 0 || this.fileFlights.length > 0;
  }

  layout() {
    const c = this.compact, w = this.w;
    if (this.media) {
      // no lane headers or label row: the layout page labels the lanes in HTML
      const pad = 4, { barH, tileH, gap } = MOPT;
      const yA = 4, yS = yA + barH + gap, yB = yS + tileH + gap, yArch = yB + barH + 30;
      return { pad, x0: pad, bw: w - 2 * pad, barH, yAh: 0, yA, yBh: 0, yS, tileH, yLab: yB + 4, yB, yArch, wideShelf: true };
    }
    const pad = w < 480 ? 10 : 14;
    const barH = c ? 24 : 30;
    const yAh = c ? 15 : 17;
    const yA = yAh + (c ? 9 : 11);
    const yBh = yA + barH + (c ? 24 : 28);
    const tileH = c ? 24 : 28;
    const yS = yBh + (c ? 12 : 14);         // pinned-files shelf
    const yLab = yS + tileH + (c ? 16 : 18);  // label row: U · window W · R
    const yB = yLab + (c ? 11 : 12);
    const yArch = yB + barH + (c ? 30 : 34);  // room for the search_history pill
    const bw = w - 2 * pad;
    return { pad, x0: pad, bw, barH, yAh, yA, yBh, yS, tileH, yLab, yB, yArch, wideShelf: bw >= 700 };
  }

  draw(C) {
    const { g, w, player } = this;
    if (!w) return;
    const need = this.neededHeight();
    if (need !== this.h) this.setHeight(need);
    const h = this.h;
    const sim = player.sim, p = sim.params, e = player.event, prog = player.prog;
    const L = this.layout();
    const { x0, bw, barH } = L;
    const ppt = bw / sim.scaleTokens;
    const fs = this.compact || w < 480 ? 11 : 12;
    const narrow = w < 520;
    const tNow = now();
    g.clearRect(0, 0, w, h);
    g.textBaseline = "middle";

    // History grows by one turn during call 0 of each turn.
    const grow = e.call === 0 ? ease(clamp(prog / 0.6)) : 1;
    const Hprev = Math.max(0, e.H - p.t);
    const Hv = lerp(Hprev, e.H, grow);
    const active = player.playing && prog < 1;
    const sweepX = (len) => ease(clamp(prog / 0.92)) * len;

    /** Lane header: title left, the longest info variant that fits on the right. */
    const header = (y, color, title, infos) => {
      g.fillStyle = color; rrect(g, x0, y - 5, 10, 10, 2.5); g.fill();
      g.font = `600 ${fs + 1}px ${C.font}`; g.fillStyle = C.ink; g.textAlign = "left";
      g.fillText(title, x0 + 16, y);
      const titleR = x0 + 16 + g.measureText(title).width + 12;
      g.font = `${fs}px ${C.font}`; g.fillStyle = C.ink2; g.textAlign = "right";
      const info = [].concat(infos).find((s) => x0 + bw - g.measureText(s).width >= titleR);
      if (info) g.fillText(info, x0 + bw, y);
    };
    const status = (call) => (!call || call.tok === 0 ? "empty" : call.cached === 0 ? "fresh" : call.fresh === 0 ? "cached" : "mixed");
    const fillFor = (s) => (s === "fresh" ? C.fresh : C.cached);
    const separators = (fromTok, toTok, xAt, y, minPx = 3.5) => {
      if (p.t * ppt < minPx) return;
      g.strokeStyle = C.surface; g.lineWidth = 1.5; g.beginPath();
      for (let m = Math.floor(fromTok / p.t) + 1; m * p.t < toTok; m++) {
        const x = xAt(m * p.t); g.moveTo(x, y + 1); g.lineTo(x, y + barH - 1);
      }
      g.stroke();
    };
    const sweep = (x, y, len) => {
      if (!active || len < 2) return;
      const band = Math.max(36, Math.min(120, len * 0.22));
      const sx = x - band + sweepX(len + band);
      const gr = g.createLinearGradient(sx, 0, sx + band, 0);
      gr.addColorStop(0, "rgba(255,255,255,0)"); gr.addColorStop(0.75, C.sweep); gr.addColorStop(1, "rgba(255,255,255,0)");
      g.save(); rrect(g, x, y, len, barH, 4); g.clip();
      g.fillStyle = gr; g.fillRect(sx, y, band, barH); g.restore();
    };
    const inLabel = (txt, x, y, wpx) => {
      if (this.media) return;
      g.font = `600 ${fs - 1}px ${C.font}`;
      if (g.measureText(txt).width + 12 > wpx) return;
      g.fillStyle = C.on; g.textAlign = "left"; g.fillText(txt, x + 7, y + barH / 2 + 0.5);
    };

    // ---- Lane A: full history --------------------------------------------
    const idle = !e.base;
    const baseNo = e.retrieval ? (e.call === 0 ? 1 : e.call) : e.call + 1;
    const bs = status(e.base);
    const infoA = idle ? ["idle (has everything)", "idle"]
      : [`call ${baseNo}/${p.k + 1} · ${fmtShort(e.base.tok)} tok${bs === "empty" ? "" : " · " + bs}`,
         `call ${baseNo}/${p.k + 1} · ${fmtShort(e.base.tok)} tok`, `${fmtShort(e.base.tok)} tok`];
    if (!this.media) header(L.yAh, C.base, narrow ? "Full history" : "Full history (baseline)", infoA);
    g.fillStyle = C.surface2; rrect(g, x0, L.yA, bw, barH, 5); g.fill();
    const lenA = Hv * ppt;
    if (lenA > 0.5) {
      g.globalAlpha = idle ? 0.35 : 1;
      g.fillStyle = idle ? C.cached : fillFor(bs === "empty" ? "cached" : bs);
      rrect(g, x0, L.yA, lenA, barH, 4); g.fill();
      separators(0, Hv, (tok) => x0 + tok * ppt, L.yA);
      g.globalAlpha = 1;
      if (!idle) { sweep(x0, L.yA, lenA); inLabel(bs, x0, L.yA, lenA); }
    } else {
      g.font = `${fs}px ${C.font}`; g.fillStyle = C.muted; g.textAlign = "left";
      g.fillText("empty — first turn, nothing to reread yet", x0 + 8, L.yA + barH / 2);
    }

    // ---- Lane B: rolling window ------------------------------------------
    const ws = status(e.win);
    const winInfo = [
      `call ${e.call + 1}/${e.calls} · ${fmtShort(e.win.tok)} tok${ws === "empty" ? "" : " · " + (ws === "mixed" ? "cached + R fresh" : ws)}`,
      `call ${e.call + 1}/${e.calls} · ${fmtShort(e.win.tok)} tok${ws === "empty" ? "" : " · " + (ws === "mixed" ? "+R fresh" : ws)}`,
      `call ${e.call + 1}/${e.calls} · ${fmtShort(e.win.tok)} tok`, `${fmtShort(e.win.tok)} tok`];
    if (!this.media) header(L.yBh, C.win, narrow ? "Rolling window" : "Rolling window manager", winInfo);
    const yB = L.yB;
    const uOn = e.evicting;
    const uFade = uOn && e.turn === sim.evictStart && e.call === 0 ? grow : uOn ? 1 : 0;
    const Uw = p.U > 0 ? Math.max(10, p.U * ppt) : 0;
    const winX = x0 + (Uw ? Uw + 4 : 0);
    const visible = Math.min(Hv, p.W);
    const winLen = visible * ppt;
    const ctxStatus = ws === "mixed" ? "cached" : ws === "empty" ? "cached" : ws;

    // ---- Pinned files shelf: persistent, never evicted -------------------
    const plan = this.pinPlan;
    const pinned = plan.stateAt[e.turn] || [];
    const dtDraw = clamp(tNow - this.lastDraw, 0, 0.1); this.lastDraw = tNow;
    this.pops = this.pops.filter((q) => tNow - q.t0 < 0.9);
    this.badges = this.badges.filter((b) => tNow - b.t0 < b.dur);
    const yS = L.yS, tH = L.tileH, wideShelf = bw >= 700;
    iconPin(g, x0 + 6, yS + tH / 2, 13, C.pin);
    g.font = `600 ${fs}px ${C.font}`; g.fillStyle = C.ink; g.textAlign = "left";
    const shelfLabel = narrow || this.media ? "" : this.compact ? "Pinned" : "Pinned files";
    if (shelfLabel) g.fillText(shelfLabel, x0 + 16, yS + tH / 2);
    const tilesX = x0 + (shelfLabel ? 16 + g.measureText(shelfLabel).width + 10 : 18);
    const tilesEnd = x0 + bw - (wideShelf && !this.media ? 300 : 0);
    g.font = `${fs - 1}px ${C.font}`;
    const natural = Math.max(0, ...pinned.map((f) => g.measureText(f.file).width + 30));
    const tW = pinned.length ? Math.max(34, Math.min(natural, (tilesEnd - tilesX) / pinned.length - 6)) : 0;
    const fitName = (s) => {
      if (g.measureText(s).width <= tW - 28) return s;
      const b = s.replace(/\.md$/, "");
      if (g.measureText(b).width <= tW - 28) return b;
      let t = b;
      while (t.length > 1 && g.measureText(`${t}…`).width > tW - 28) t = t.slice(0, -1);
      return tW - 28 < 10 ? "" : `${t}…`;
    };
    const seen = new Set();
    const tiles = pinned.map((f, idx) => {
      const target = tilesX + idx * (tW + 6);
      const prev = this.tileX.get(f.file);
      const x = prev == null || reducedMotion() ? target : prev + (target - prev) * Math.min(1, dtDraw * 12);
      this.tileX.set(f.file, x); seen.add(f.file);
      return { ...f, x };
    });
    for (const k of [...this.tileX.keys()]) if (!seen.has(k)) this.tileX.delete(k);
    const strip = fillFor(ctxStatus);
    const drawTile = (x, y, wT, hT, f, alpha, withName = true) => {
      g.globalAlpha = alpha;
      g.fillStyle = C.surface; rrect(g, x, y, wT, hT, 5); g.fill();
      g.globalAlpha = alpha * 0.13; g.fillStyle = C.pin; rrect(g, x, y, wT, hT, 5); g.fill();
      g.globalAlpha = alpha;
      g.strokeStyle = C.pin; g.lineWidth = 1.5; rrect(g, x + 0.75, y + 0.75, wT - 1.5, hT - 1.5, 4.5); g.stroke();
      g.fillStyle = C.pin; g.globalAlpha = alpha * 0.7;
      g.beginPath(); g.moveTo(x + wT - 8, y + 0.75); g.lineTo(x + wT - 0.75, y + 8); g.lineTo(x + wT - 8, y + 8); g.closePath(); g.fill();
      g.globalAlpha = alpha;
      if (wT >= 22) (f.by === "user" ? iconUser : iconAgent)(g, x + 10, y + hT / 2 - 1, Math.min(12, hT * 0.45), C.ink2, C.surface);
      const name = withName && wT >= tW * 0.95 ? fitName(f.file) : "";
      if (name) { g.font = `${fs - 1}px ${C.font}`; g.fillStyle = C.ink; g.textAlign = "left"; g.fillText(name, x + 19, y + hT / 2 - 1); }
      g.fillStyle = strip; g.fillRect(x + 3, y + hT - 4, wT - 6, 2);
      g.globalAlpha = 1;
    };
    for (const t of tiles) {
      const pop = this.pops.filter((q) => q.file === t.file).at(-1);
      let alpha = 1, scale = 1;
      if (pop && pop.kind === "pin") { const k = clamp((tNow - pop.t0) / 0.35); alpha = k; scale = 0.7 + 0.3 * easeOut(k); }
      const wT = tW * scale, hT = tH * scale;
      drawTile(t.x + (tW - wT) / 2, yS + (tH - hT) / 2, wT, hT, t, alpha);
      if (pop) {
        const k = clamp((tNow - pop.t0) / 0.9);
        g.strokeStyle = C.pin; g.lineWidth = 2; g.globalAlpha = 1 - k;
        rrect(g, t.x - 2 - k * 5, yS - 2 - k * 5, tW + 4 + k * 10, tH + 4 + k * 10, 7); g.stroke(); g.globalAlpha = 1;
      }
    }
    if (tiles.length) {
      const sx0 = tilesX, sLen = tiles.length * (tW + 6) - 6;
      if (active && sLen > 2) {
        const band = Math.max(30, Math.min(90, sLen * 0.3));
        const bx = sx0 - band + sweepX(sLen + band);
        const gr = g.createLinearGradient(bx, 0, bx + band, 0);
        gr.addColorStop(0, "rgba(255,255,255,0)"); gr.addColorStop(0.75, C.sweep); gr.addColorStop(1, "rgba(255,255,255,0)");
        g.save(); g.globalAlpha = 0.55; rrect(g, sx0, yS, sLen, tH, 5); g.clip(); g.fillStyle = gr; g.fillRect(bx, yS, band, tH); g.restore();
      }
    } else {
      g.font = `${fs - 1}px ${C.font}`; g.fillStyle = C.muted; g.textAlign = "left";
      g.fillText("nothing pinned", tilesX, yS + tH / 2);
    }
    // pinned files feed the U block in the bar below
    if (Uw) {
      g.strokeStyle = C.pin; g.lineWidth = 1.25; g.setLineDash([2, 3]);
      g.beginPath(); g.moveTo(x0 + Uw / 2, yS + tH / 2 + 9); g.lineTo(x0 + Uw / 2, L.yLab - 8); g.stroke(); g.setLineDash([]);
    }

    // pin / unpin badge (user or agent); placed on the shelf when wide, else in the archive
    const liveBadge = this.badges.at(-1);
    const badgeList = liveBadge ? liveBadge.list : plan.byTurn.get(e.turn);
    let badge = null;
    if (badgeList) {
      const a = liveBadge ? Math.min(clamp((tNow - liveBadge.t0) / 0.15), clamp((liveBadge.t0 + liveBadge.dur - tNow) / 0.4)) : 1;
      badge = { list: badgeList, alpha: a };
    }
    /** Badge sized to its text; wraps onto two lines (at the arrow, else mid-sentence) rather than truncating. */
    const drawBadge = (rightX, cy, maxW) => {
      const x = badge.list[0];
      const text = badgeText(badge.list);
      g.font = `600 ${fs - 1}px ${C.font}`;
      const room = maxW - 52;
      let lines = [text];
      if (g.measureText(text).width > room) {
        const arrow = text.indexOf(" → ");
        if (arrow > 0) lines = [text.slice(0, arrow), text.slice(arrow + 1)];
        else {
          const words = text.split(" ");
          let best = 1, bestDiff = Infinity;
          for (let i = 1; i < words.length; i++) {
            const d = Math.abs(g.measureText(words.slice(0, i).join(" ")).width - g.measureText(words.slice(i).join(" ")).width);
            if (d < bestDiff) { bestDiff = d; best = i; }
          }
          lines = [words.slice(0, best).join(" "), words.slice(best).join(" ")];
        }
        // last resort for very narrow canvases: shorten a line that still overflows
        lines = lines.map((s) => { let t = s; while (g.measureText(t).width > room && t.length > 6) t = `${t.slice(0, -2)}…`; return t; });
      }
      const lh = fs + 2;
      const bwid = Math.max(...lines.map((s) => g.measureText(s).width)) + 52;
      const bh = lines.length === 1 ? 22 : 9 + lh * lines.length;
      const bx = rightX - bwid, by = cy - bh / 2;
      g.globalAlpha = badge.alpha;
      g.fillStyle = C.surface; rrect(g, bx, by, bwid, bh, 11); g.fill();
      g.strokeStyle = C.pin; g.lineWidth = 1.5; rrect(g, bx + 0.75, by + 0.75, bwid - 1.5, bh - 1.5, 10.5); g.stroke();
      (x.actor === "user" ? iconUser : iconAgent)(g, bx + 13, cy, 12, C.ink2, C.surface);
      iconPin(g, bx + 29, cy, 12, C.pin, x.action === "unpin");
      g.fillStyle = C.ink; g.textAlign = "left";
      lines.forEach((s, i) => g.fillText(s, bx + 42, cy + 0.5 + (i - (lines.length - 1) / 2) * lh));
      g.globalAlpha = 1;
    };
    // media: the badge sits in the empty right part of the window lane
    if (badge && this.media) drawBadge(x0 + bw, L.yB + barH / 2, bw * 0.6);
    else if (badge && wideShelf) drawBadge(x0 + bw, yS + tH / 2, 300);

    // capacity frame W
    g.setLineDash([4, 3]); g.strokeStyle = C.muted; g.lineWidth = 1;
    rrect(g, winX - 2.5, yB - 3.5, p.W * ppt + 5, barH + 7, 6); g.stroke();
    g.setLineDash([]);

    // U block
    if (Uw) {
      if (uFade > 0) {
        g.globalAlpha = uFade;
        g.fillStyle = fillFor(ctxStatus); rrect(g, x0, yB, Uw, barH, 4); g.fill();
        g.strokeStyle = C.pin; g.lineWidth = 2; rrect(g, x0 + 1, yB + 1, Uw - 2, barH - 2, 3.5); g.stroke();
        g.globalAlpha = 1;
      } else {
        g.setLineDash([2, 2]); g.strokeStyle = C.pin; g.lineWidth = 1;
        rrect(g, x0 + 0.5, yB + 0.5, Uw - 1, barH - 1, 4); g.stroke(); g.setLineDash([]);
      }
    }

    // window body
    if (winLen > 0.5) {
      g.fillStyle = fillFor(ctxStatus); rrect(g, winX, yB, winLen, barH, 4); g.fill();
      const start = Hv - visible;
      separators(start, Hv, (tok) => winX + (tok - start) * ppt, yB, 3);
      // the partially clipped oldest turn gets a soft fade
      if (Hv > p.W && p.t * ppt > 6) {
        const cut = Math.min((p.t - (start % p.t)) * ppt, winLen);
        const gr = g.createLinearGradient(winX, 0, winX + cut, 0);
        gr.addColorStop(0, C.surface); gr.addColorStop(1, "rgba(0,0,0,0)");
        g.globalAlpha = 0.5; g.fillStyle = gr; g.fillRect(winX, yB, cut, barH); g.globalAlpha = 1;
      }
      inLabel(ws === "mixed" ? "cached" : ws, winX, yB, winLen);
    } else if (!Uw || !uOn) {
      g.font = `${fs}px ${C.font}`; g.fillStyle = C.muted; g.textAlign = "left";
      g.fillText("empty", winX + 8, yB + barH / 2);
    }

    // R block (retrieved snippet)
    let rBox = null;
    if (e.retrieval && e.call >= 1 && p.R > 0) {
      const grR = e.call === 1 ? easeOut(clamp(prog / 0.5)) : 1;
      const rw = Math.max(8, p.R * ppt) * grR;
      const rx = winX + winLen + 4;
      rBox = { x: rx, w: Math.max(8, p.R * ppt), y: yB };
      g.fillStyle = e.call === 1 || p.variant === "pessimistic" ? C.fresh : C.cached;
      rrect(g, rx, yB, rw, barH, 4); g.fill();
      g.strokeStyle = C.archive; g.lineWidth = 2; rrect(g, rx + 1, yB + 1, Math.max(0, rw - 2), barH - 2, 3); g.stroke();
    }
    const endX = rBox ? rBox.x + rBox.w : winX + winLen;
    if (uOn || winLen > 0) sweep(x0, yB, endX - x0);

    // label row above the bar: U · window W · R, placed left to right without overlaps
    if (!this.media) {
      const items = [];
      const frameRight = winX + p.W * ppt + 2;
      if (Uw) items.push({ text: "U", font: `700 ${fs - 1}px ${C.font}`, color: uFade > 0 ? C.pin : C.muted, cx: x0 + Uw / 2 });
      const wText = narrow ? `W = ${tokLabel(p.W)}` : `window W = ${tokLabel(p.W)}`;
      items.push({ text: wText, font: `${fs - 1}px ${C.font}`, color: C.ink2, right: frameRight });
      if (rBox) items.push({ text: `R = ${tokLabel(p.R)}`, font: `700 ${fs - 1}px ${C.font}`, color: C.ink, cx: rBox.x + rBox.w / 2 });
      let prevR = -Infinity;
      for (const it of items) {
        g.font = it.font;
        const tw = g.measureText(it.text).width;
        let l = it.cx != null ? it.cx - tw / 2 : it.right - tw;
        l = Math.max(l, prevR + 8, x0);
        if (l + tw > x0 + bw) continue;
        g.fillStyle = it.color; g.textAlign = "left"; g.fillText(it.text, l, L.yLab);
        prevR = l + tw;
      }
    }

    // ---- Archive: embedded, searchable history --------------------------
    const AG = this.archGeom(L);
    const A = { x: x0, y: L.yArch, w: bw, h: AG.archH };
    g.fillStyle = C.surface2; rrect(g, A.x, A.y, A.w, A.h, 8); g.fill();
    g.strokeStyle = C.border; g.lineWidth = 1; rrect(g, A.x + 0.5, A.y + 0.5, A.w - 1, A.h - 1, 8); g.stroke();
    const count = Hv > p.W ? Math.ceil((Hv - p.W) / p.t - 1e-9) : 0;
    const evTok = Math.max(0, Hv - p.W);
    const hy = A.y + (this.media ? 8 : 15);
    const archTitle = narrow ? "Embedded history" : "Embedded history — search_history()";
    g.font = `600 ${fs}px ${C.font}`;
    // files that were unpinned also age out into the history: still searchable
    this.fileFlights = this.fileFlights.filter((q) => tNow - q.t0 < q.dur);
    const unpinned = plan.unpinnedAt[e.turn] || 0;
    const fileSlot0 = this.media ? A.x + 14 : A.x + 23 + g.measureText(archTitle).width + 12;
    const fileSlot = (i) => ({ x: fileSlot0 + i * 11, y: hy });
    const shownFiles = Math.max(0, unpinned - this.fileFlights.length);
    const drawMiniFile = (x, y, alpha = 1) => {
      g.globalAlpha = alpha; g.strokeStyle = C.pin; g.lineWidth = 1.25; g.fillStyle = C.surface;
      g.beginPath(); g.moveTo(x - 3.5, y - 5); g.lineTo(x + 1.5, y - 5); g.lineTo(x + 3.5, y - 3); g.lineTo(x + 3.5, y + 5); g.lineTo(x - 3.5, y + 5); g.closePath();
      g.fill(); g.stroke(); g.globalAlpha = 1;
    };
    const maxMini = this.media ? 0 : narrow ? 4 : 8;
    // drawn last, over a backing band, so the retrieval beam never runs through the text
    const drawArchHeader = () => {
      if (this.media) return; // lanes are labelled in HTML; no header band over the dots
      g.fillStyle = C.surface2; g.fillRect(A.x + 1, A.y + 3, A.w - 2, 24);
      g.fillStyle = C.archive; g.beginPath(); g.arc(A.x + 13, hy, 4, 0, Math.PI * 2); g.fill();
      g.font = `600 ${fs}px ${C.font}`; g.fillStyle = C.ink; g.textAlign = "left";
      g.fillText(archTitle, A.x + 23, hy);
      for (let i = 0; i < Math.min(shownFiles, maxMini); i++) { const s0 = fileSlot(i); drawMiniFile(s0.x, s0.y); }
      if (shownFiles > maxMini) {
        g.font = `${fs - 2}px ${C.font}`; g.fillStyle = C.ink2; g.textAlign = "left";
        g.fillText(`+${shownFiles - maxMini}`, fileSlot(maxMini).x - 3, hy);
      }
      g.font = `${fs - 1}px ${C.font}`; g.fillStyle = C.ink2; g.textAlign = "right";
      const fileNote = unpinned ? ` · ${unpinned} unpinned file${unpinned > 1 ? "s" : ""}` : "";
      const archInfo = narrow ? `${count} turns · ${fmtShort(evTok)} tok`
        : w < 820 ? `${count} turns · ${fmtShort(evTok)} tok${fileNote}`
        : `${count} evicted turns · ${fmtShort(evTok)} tok${fileNote} · verbatim, nothing lost`;
      g.fillText(archInfo, A.x + A.w - 10, hy);
    };

    const maxDots = AG.maxDots, s = AG.s, cols = AG.cols;
    const gx = A.x + 12, gy = A.y + AG.hdr;
    const dotR = Math.max(1.2, s * 0.31);
    const dotPos = (i) => ({ x: gx + (i % cols) * s + s / 2, y: gy + Math.floor(i / cols) * s + s / 2 });

    // flights in progress hide their destination dot
    this.flights = this.flights.filter((f) => {
      if (tNow - f.t0 < f.dur) return true;
      this.landings.push({ dot: f.dot, t0: tNow }); return false;
    });
    this.landings = this.landings.filter((l) => tNow - l.t0 < 0.6);
    const hidden = new Set(this.flights.map((f) => f.dot));

    if (count === 0) {
      g.font = `${fs}px ${C.font}`; g.fillStyle = C.muted; g.textAlign = "center";
      const empty = narrow ? "Nothing evicted yet" : `Nothing evicted yet — the whole history (${fmtShort(Hv)} tok) still fits in W`;
      g.fillText(empty, A.x + A.w / 2, gy + AG.gridH / 2);
    } else {
      g.fillStyle = C.archive;
      g.globalAlpha = 0.85;
      g.beginPath();
      for (let i = 0; i < count; i++) {
        if (hidden.has(i)) continue;
        const d = dotPos(i); g.moveTo(d.x + dotR, d.y); g.arc(d.x, d.y, dotR, 0, Math.PI * 2);
      }
      g.fill(); g.globalAlpha = 1;
      for (const l of this.landings) {
        if (l.dot >= count) continue;
        const k = (tNow - l.t0) / 0.6, d = dotPos(l.dot);
        g.strokeStyle = C.archive; g.globalAlpha = 1 - k; g.lineWidth = 1.5;
        g.beginPath(); g.arc(d.x, d.y, dotR + 2 + k * 7, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
      }
    }

    // eviction flights: oldest chunk leaves the window and drops into the archive
    for (const f of this.flights) {
      const k = clamp((tNow - f.t0) / f.dur), ke = ease(k);
      const d = dotPos(Math.min(f.dot, maxDots - 1));
      const fw = f.chunk * ppt;
      const sx = winX + fw / 2, sy = yB + barH / 2;
      const cx = Math.max(x0 + 6, winX - 26), cy = (sy + d.y) / 2 - 6;
      const bx = (1 - ke) ** 2 * sx + 2 * (1 - ke) * ke * cx + ke ** 2 * d.x;
      const by = (1 - ke) ** 2 * sy + 2 * (1 - ke) * ke * cy + ke ** 2 * d.y;
      const ww = lerp(fw, dotR * 2, ke), hh = lerp(barH, dotR * 2, ke);
      g.globalAlpha = 0.95;
      g.fillStyle = k < 0.35 ? C.cached : C.archive;
      rrect(g, bx - ww / 2, by - hh / 2, ww, hh, lerp(3, dotR, ke)); g.fill();
      g.globalAlpha = 1;
    }

    // retrieval: search → beam from a matching archive dot to the R block
    if (e.retrieval && count > 0 && p.R > 0) {
      const tgt = hashTurn(e.turn) % count;
      const d = dotPos(tgt);
      const q = QUERIES[hashTurn(e.turn * 3) % QUERIES.length];
      const searching = e.call === 0;
      const strength = searching ? clamp(prog * 1.5) : e.call === 1 ? 1 : 0.45;
      g.strokeStyle = C.archive; g.lineWidth = 2; g.globalAlpha = strength;
      g.beginPath(); g.arc(d.x, d.y, dotR + 3 + (searching ? Math.sin(tNow * 9) * 1.2 : 0), 0, Math.PI * 2); g.stroke();
      g.fillStyle = C.archive; g.beginPath(); g.arc(d.x, d.y, dotR + 1, 0, Math.PI * 2); g.fill();
      g.globalAlpha = 1;
      if (rBox) {
        const tx = rBox.x + rBox.w / 2, ty = yB + barH + 2;
        const cx2 = (d.x + tx) / 2, cy2 = Math.min(d.y, ty) + (Math.abs(d.y - ty)) * 0.15;
        const upto = e.call === 1 ? easeOut(clamp(prog / 0.5)) : 1;
        g.strokeStyle = C.archive; g.lineWidth = e.call === 1 ? 2.5 : 1.5; g.globalAlpha = e.call === 1 ? 0.95 : 0.4;
        g.setLineDash([5, 4]); g.lineDashOffset = -tNow * 30;
        g.beginPath(); g.moveTo(d.x, d.y);
        const N = 24;
        for (let j = 1; j <= Math.round(N * upto); j++) {
          const u = j / N;
          g.lineTo((1 - u) ** 2 * d.x + 2 * (1 - u) * u * cx2 + u * u * tx, (1 - u) ** 2 * d.y + 2 * (1 - u) * u * cy2 + u * u * ty);
        }
        g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      }
      // label pill between lane B and the archive
      const label = searching
        ? `search_history("${q}") …`
        : `search_history("${q}") → ${fmtShort(p.R)} tok`;
      g.font = `${fs - 1}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      let lw = g.measureText(label).width;
      let text = label;
      if (lw + 16 > bw) { text = searching ? "search_history(…) …" : `search_history(…) → ${fmtShort(p.R)} tok`; lw = g.measureText(text).width; }
      const anchor = rBox ? rBox.x + rBox.w / 2 : winX + winLen;
      const px = clamp(anchor - lw / 2 - 8, x0, x0 + bw - lw - 16);
      const py = yB + barH + 7;
      g.globalAlpha = searching ? clamp(prog * 2) : e.call === 1 ? 1 : 0.7;
      g.fillStyle = C.surface; rrect(g, px, py, lw + 16, 17, 8.5); g.fill();
      g.strokeStyle = C.archive; g.lineWidth = 1.25; rrect(g, px + 0.5, py + 0.5, lw + 15, 16, 8); g.stroke();
      g.fillStyle = C.ink; g.textAlign = "left"; g.fillText(text, px + 8, py + 9);
      g.globalAlpha = 1;
    }

    drawArchHeader();

    // unpinned files fly from the shelf into the history (they stay searchable)
    this.fileFlights.forEach((q, j) => {
      const k = ease(clamp((tNow - q.t0) / q.dur));
      const dst = fileSlot(Math.min(unpinned - this.fileFlights.length + j, maxMini));
      const sx = q.fromX + tW / 2, sy = yS + tH / 2;
      const cx = Math.max(x0 + 10, Math.min(sx, dst.x) - 30), cy = (sy + dst.y) / 2;
      const bx = (1 - k) ** 2 * sx + 2 * (1 - k) * k * cx + k * k * dst.x;
      const by = (1 - k) ** 2 * sy + 2 * (1 - k) * k * cy + k * k * dst.y;
      if (k < 0.85) {
        const wT = lerp(tW, 8, k), hT = lerp(tH, 10, k);
        drawTile(bx - wT / 2, by - hT / 2, wT, hT, { file: q.file, by: q.by }, 1 - k * 0.3, false);
      } else drawMiniFile(bx, by);
    });

    // narrow layouts: the pin / unpin badge sits inside the archive, bottom right
    if (badge && !wideShelf && !this.media) drawBadge(A.x + A.w - 8, A.y + A.h - AG.badgeRow / 2 - 3, A.w - 16);
  }
}

// ---------------------------------------------------------------------------
// Cumulative chart

const niceStep = (range, target) => {
  const raw = range / target, mag = 10 ** Math.floor(Math.log10(raw));
  const r = raw / mag;
  return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag;
};

class ChartScene {
  constructor(canvas, player) {
    this.canvas = canvas; this.g = canvas.getContext("2d"); this.player = player;
    this.mode = "tokens"; this.hover = null; this.w = 0; this.h = 0;
    this.zoom = MEDIA ? MOPT.chartZoom : 1;
  }
  resize(w) {
    const h = MEDIA ? MOPT.chartH : w < 520 ? 260 : 320;
    const dpr = Math.min(window.devicePixelRatio || 1, 3), z = this.zoom;
    this.w = w / z; this.h = h;
    this.canvas.style.height = `${h * z}px`;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * z * dpr);
    this.g.setTransform(dpr * z, 0, 0, dpr * z, 0, 0);
  }
  geom() {
    const narrow = this.w < 520 && !MEDIA;
    const m = MEDIA ? { l: 44, r: 80, t: 36, b: 18 } : { l: narrow ? 40 : 64, r: narrow ? 12 : 92, t: 50, b: 30 };
    return { ...m, pw: this.w - m.l - m.r, ph: this.h - m.t - m.b };
  }
  turnAt(px) {
    const G = this.geom(), n = this.player.sim.params.n;
    return clamp(Math.round(((px - G.l) / G.pw) * n), 0, n);
  }
  draw(C) {
    const { g, w, h, player } = this;
    if (!w) return;
    const sim = player.sim, n = sim.params.n, tok = this.mode === "tokens";
    const G = this.geom(), narrow = w < 520 && !MEDIA;
    const fs = narrow ? 10.5 : 11.5;
    const bKey = tok ? "bTok" : "bCost", wKey = tok ? "wTok" : "wCost";
    const fmt = tok ? fmtShort : money;
    const trim = (x) => String(+x.toFixed(2));
    const fmtAxis = tok
      ? (v) => (v >= 1e6 ? `${trim(v / 1e6)}M` : v >= 1e3 ? `${trim(v / 1e3)}k` : `${v}`)
      : (v) => `$${trim(v)}`;
    const yMaxRaw = Math.max(sim.turns[n - 1].cum[bKey], sim.turns[n - 1].cum[wKey]) || 1;
    const step = niceStep(yMaxRaw, narrow ? 4 : 5);
    const yMax = Math.ceil(yMaxRaw / step) * step;
    const X = (i) => G.l + (i / n) * G.pw;
    const Y = (v) => G.t + G.ph - (v / yMax) * G.ph;
    g.clearRect(0, 0, w, h);
    g.textBaseline = "middle";

    // grid + y axis
    g.font = `${fs}px ${C.font}`;
    g.strokeStyle = C.border; g.lineWidth = 1; g.fillStyle = C.muted; g.textAlign = "right";
    for (let v = 0; v <= yMax + 1e-12; v += step) {
      const y = Math.round(Y(v)) + 0.5;
      g.beginPath(); g.moveTo(G.l, y); g.lineTo(G.l + G.pw, y); g.stroke();
      g.fillText(fmtAxis(v), G.l - 7, y);
    }
    // x axis
    const xs = niceStep(n, narrow ? 4 : 8);
    g.textAlign = "center";
    for (let i = 0; i <= n; i += xs) g.fillText(String(i), X(i), G.t + G.ph + 14);
    g.textAlign = "right";
    if (!MEDIA) g.fillText("turn", G.l + G.pw, G.t + G.ph + 26 > h - 4 ? G.t + G.ph + 14 : G.t + G.ph + 26);
    if (!narrow && !MEDIA) {
      g.save(); g.translate(11, G.t + G.ph / 2); g.rotate(-Math.PI / 2); g.textAlign = "center";
      g.fillText(tok ? "cumulative input tokens" : "cumulative cost ($)", 0, 0); g.restore();
    }

    // markers
    const markers = [
      sim.evictStart && { i: sim.evictStart, label: `eviction starts · ${sim.evictStart}` },
      !MEDIA && sim.crossover && { i: sim.crossover, label: `per-turn crossover · ${sim.crossover}` },
      sim.breakeven && { i: sim.breakeven, label: `${MEDIA ? "breakeven" : "cumulative breakeven"} · ${sim.breakeven}` },
    ].filter(Boolean);
    const rows = [];
    g.font = `${fs}px ${C.font}`;
    for (const mk of markers) {
      const x = Math.round(X(mk.i)) + 0.5;
      g.strokeStyle = C.muted; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x, G.t - 4); g.lineTo(x, G.t + G.ph); g.stroke(); g.setLineDash([]);
      const tw = g.measureText(mk.label).width;
      let lx = clamp(x - tw / 2, 2, w - tw - 2), row = 0;
      while (rows[row] !== undefined && lx < rows[row] + 8) row++;
      rows[row] = lx + tw;
      g.fillStyle = C.ink2; g.textAlign = "left"; g.fillText(mk.label, lx, 10 + row * 13);
    }

    // lines: full session faint, bold up to the cursor
    const pos = player.turnPos();
    const cur = player.cum();
    const line = (key, color, upto, width, alpha) => {
      g.strokeStyle = color; g.lineWidth = width; g.globalAlpha = alpha; g.lineJoin = "round";
      g.beginPath(); g.moveTo(X(0), Y(0));
      const last = upto == null ? n : Math.floor(upto);
      for (let i = 1; i <= last; i++) g.lineTo(X(i), Y(sim.turns[i - 1].cum[key]));
      if (upto != null) g.lineTo(X(pos), Y(cur[key]));
      g.stroke(); g.globalAlpha = 1;
    };
    line(bKey, C.base, null, 1.5, 0.3);
    line(wKey, C.win, null, 1.5, 0.3);
    line(bKey, C.base, pos, 2.5, 1);
    line(wKey, C.win, pos, 2.5, 1);

    // cursor
    const cx = X(pos);
    g.strokeStyle = C.ink2; g.lineWidth = 1; g.beginPath(); g.moveTo(cx, G.t); g.lineTo(cx, G.t + G.ph); g.stroke();
    for (const [key, color] of [[bKey, C.base], [wKey, C.win]]) {
      g.fillStyle = color; g.strokeStyle = C.surface; g.lineWidth = 2;
      g.beginPath(); g.arc(cx, Y(cur[key]), 4.5, 0, Math.PI * 2); g.fill(); g.stroke();
    }

    // direct end labels
    if (!narrow) {
      let yb = Y(sim.turns[n - 1].cum[bKey]), yw = Y(sim.turns[n - 1].cum[wKey]);
      if (Math.abs(yb - yw) < 28) { const mid = (yb + yw) / 2; yb = mid - 14; yw = mid + 14; }
      g.textAlign = "left";
      for (const [y, color, name, v] of [[yb, C.base, "Full history", sim.turns[n - 1].cum[bKey]], [yw, C.win, "Window", sim.turns[n - 1].cum[wKey]]]) {
        g.fillStyle = color; g.fillRect(G.l + G.pw + 8, y - 6, 3, 12);
        g.fillStyle = C.ink; g.font = `600 ${fs}px ${C.font}`; g.fillText(name, G.l + G.pw + 15, y - 6);
        g.fillStyle = C.ink2; g.font = `${fs}px ${C.font}`; g.fillText(fmt(v), G.l + G.pw + 15, y + 7);
      }
    }

    // hover crosshair + tooltip
    if (this.hover != null) {
      const i = this.hover, x = X(i);
      const b = i ? sim.turns[i - 1].cum[bKey] : 0, wv = i ? sim.turns[i - 1].cum[wKey] : 0;
      g.strokeStyle = C.muted; g.lineWidth = 1; g.beginPath(); g.moveTo(x, G.t); g.lineTo(x, G.t + G.ph); g.stroke();
      const lines = [`Turn ${i}`, `Full history  ${fmt(b)}`, `Window  ${fmt(wv)}`, b ? `Saved  ${pctTxt((b - wv) / b)}` : "Saved  —"];
      g.font = `${fs}px ${C.font}`;
      const tw = Math.max(...lines.map((s) => g.measureText(s).width)) + 30;
      const th = lines.length * 16 + 10;
      const tx = x + 12 + tw > w ? x - 12 - tw : x + 12, ty = G.t + 6;
      g.fillStyle = C.surface; g.strokeStyle = C.border; rrect(g, tx, ty, tw, th, 6); g.fill(); g.stroke();
      lines.forEach((s, j) => {
        const yy = ty + 13 + j * 16;
        if (j === 1 || j === 2) { g.fillStyle = j === 1 ? C.base : C.win; g.fillRect(tx + 9, yy - 4, 9, 9); }
        g.fillStyle = j === 0 ? C.ink : C.ink2; g.font = `${j === 0 ? 600 : 400} ${fs}px ${C.font}`; g.textAlign = "left";
        g.fillText(s, tx + (j === 1 || j === 2 ? 24 : 9), yy);
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Shared driver: RAF loop, visibility, resize, theme.

class Driver {
  constructor(root, { onFrame, autoResume = false }) {
    this.root = root; this.onFrame = onFrame;
    this.visible = true; this.tabVisible = !document.hidden;
    this.raf = 0; this.last = 0; this.dirty = true;
    this.colors = readColors(root);
    this.wantsPlay = () => false;
    const refresh = () => { this.colors = readColors(root); this.kick(); };
    document.addEventListener("themechange", refresh);
    matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", refresh);
    document.addEventListener("visibilitychange", () => { this.tabVisible = !document.hidden; this.kick(); });
    new IntersectionObserver((ents) => { this.visible = ents[0].isIntersecting; this.kick(); }, { rootMargin: "80px" }).observe(root);
  }
  get running() { return this.visible && this.tabVisible; }
  kick() { this.dirty = true; if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame((t) => this.frame(t)); } }
  frame(ts) {
    this.raf = 0;
    const dt = Math.min(0.1, (ts - this.last) / 1000);
    this.last = ts;
    if (!this.running) return;
    const keep = this.onFrame(dt) || this.dirty;
    this.dirty = false;
    if (keep) this.raf = requestAnimationFrame((t) => this.frame(t));
  }
}

function observeWidth(node, cb) {
  let lastW = 0;
  new ResizeObserver((ents) => {
    const w = Math.floor(ents[0].contentRect.width);
    if (w && w !== lastW) { lastW = w; cb(w); }
  }).observe(node);
}

// ---------------------------------------------------------------------------
// Hero

export function mountHero(root) {
  const player = new Player({ ...DEFAULTS }, 8);
  const canvas = el("canvas", { class: "viz-canvas", role: "img",
    "aria-label": "Animation: a full-history context bar grows every turn, while the rolling window manager keeps pinned files (goal, constraints, decisions) that are never evicted plus a short window; evicted turns and unpinned files drop into a searchable embedded history." });
  const stat = (label) => { const v = el("span", { class: "hero-stat-v" }); return [el("div", { class: "hero-stat" }, v, el("span", { class: "hero-stat-l", text: label })), v]; };
  const [sTok, vTok] = stat("fewer input tokens");
  const [sCost, vCost] = stat("lower $ cost");
  const [sTurn, vTurn] = stat("turn");
  const btn = el("button", { class: "btn btn-ghost hero-play", type: "button" });
  root.append(
    el("div", { class: "hero-canvas-wrap" }, canvas),
    el("div", { class: "hero-stats" }, sTok, sCost, sTurn, btn),
  );
  const scene = new LaneScene(canvas, player, { compact: true });
  player.onEventStart = (e, vis) => scene.eventStarted(e, vis);
  let hold = 0; // seconds to linger on the final frame before looping
  player.onEnd = () => { hold = 2.5; };

  const setBtn = () => {
    const playing = player.playing || hold > 0;
    btn.textContent = playing ? "❚❚ Pause" : "▶ Play";
    btn.setAttribute("aria-label", playing ? "Pause hero animation" : "Play hero animation");
  };
  const stats = () => {
    const c = player.cum();
    vTok.textContent = c.bTok ? pctTxt((c.bTok - c.wTok) / c.bTok) : "0%";
    vCost.textContent = c.bCost ? pctTxt((c.bCost - c.wCost) / c.bCost) : "0%";
    vTurn.textContent = `${player.event.turn} / ${player.sim.params.n}`;
  };
  const drv = new Driver(root, {
    onFrame(dt) {
      if (hold > 0) {
        hold -= dt;
        if (hold <= 0) { hold = 0; player.reset(); scene.clearFx(); player.playing = true; }
      } else player.advance(dt);
      scene.draw(drv.colors); stats();
      return player.playing || hold > 0 || scene.busy;
    },
  });
  btn.addEventListener("click", () => {
    if (player.playing || hold > 0) { player.playing = false; hold = 0; }
    else { if (player.atEnd) { player.reset(); scene.clearFx(); } player.playing = true; }
    setBtn(); drv.kick();
  });
  observeWidth(canvas.parentElement, (w) => { scene.resize(w); drv.kick(); });
  if (reducedMotion()) { player.jumpToTurn(player.sim.params.n); }
  else player.playing = true;
  // An offscreen hero or hidden tab simply stops receiving frames (see Driver).
  setBtn(); stats(); drv.kick();
  return { player };
}

// ---------------------------------------------------------------------------
// Full interactive version

const PARAM_UI = [
  ["n", "Turns n", (v) => `${v}`],
  ["t", "Tokens per turn t", (v) => fmtTok(v)],
  ["W", "Window W", (v) => fmtTok(v)],
  ["k", "Tool calls per turn k", (v) => `${v}`],
  ["r", "Cache discount r = p_in / p_cached", (v) => `${(+v).toFixed(1)}×`],
  ["U", "Pinned files U (tokens)", (v) => fmtTok(v)],
  ["f", "Retrieval rate f", (v) => `${Math.round(v * 100)}%`],
  ["R", "Retrieved snippet R", (v) => fmtTok(v)],
];

export function mountFull(root, { globalKeys = false } = {}) {
  let params = { ...DEFAULTS };
  const player = new Player(params, 4);
  const uid = Math.random().toString(36).slice(2, 7);
  const id = (s) => `${s}-${uid}`;

  // ---- transport
  const bReset = el("button", { class: "btn", type: "button", "aria-label": "Reset to turn 1", title: "Reset" }, "⟲ Reset");
  const bBack = el("button", { class: "btn", type: "button", "aria-label": "Step back one call", title: "Step back (←)" }, "◀ Step");
  const bPlay = el("button", { class: "btn btn-primary", type: "button" });
  const bFwd = el("button", { class: "btn", type: "button", "aria-label": "Step forward one call", title: "Step forward (→)" }, "Step ▶");
  const speedSel = el("select", { id: id("speed") }, SPEEDS.map((s) => el("option", { value: s, selected: s === 4 }, `${s}×`)));
  const scrub = el("input", { type: "range", id: id("scrub"), min: 1, max: params.n, step: 1, value: 1 });
  const scrubOut = el("output", { for: id("scrub"), class: "mono" });
  const transport = el("div", { class: "viz-transport", role: "toolbar", "aria-label": "Playback controls" },
    el("div", { class: "btn-row" }, bReset, bBack, bPlay, bFwd,
      el("label", { class: "inline-field", for: id("speed") }, "Speed", speedSel)),
    el("div", { class: "scrub" }, el("label", { for: id("scrub") }, "Jump to turn"), scrub, scrubOut));

  // ---- lanes
  const canvas = el("canvas", { class: "viz-canvas", role: "img",
    "aria-label": "Two lanes. Top: the full history bar, reread on every model call. Bottom: pinned context files (goal, constraints, decisions) that are never evicted and form U, then the rolling window and, on retrieval turns, a retrieved snippet R. The user and the agent pin and unpin files from time to time; unpinned files and evicted turns drop into the embedded, searchable history below." });
  const sw = (cls, label) => el("span", { class: "lg" }, el("i", { class: `sw ${cls}`, "aria-hidden": "true" }), label);
  const svgIcon = (cls, inner, label) => {
    const s = el("span", { class: "lg" });
    s.innerHTML = `<svg class="${cls}" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">${inner}</svg>`;
    s.append(label);
    return s;
  };
  const legend = el("div", { class: "viz-legend" },
    sw("sw-cached", "cached read"), sw("sw-fresh", "fresh read (p_in)"), sw("sw-u", "pinned files U (never evicted)"),
    sw("sw-r", "retrieved snippet R"), sw("sw-dot", "embedded turn"), sw("sw-frame", "window capacity W"),
    svgIcon("lg-ico", `<circle cx="7" cy="4.2" r="2.6" fill="currentColor"/><path d="M1.8 13a5.2 5.2 0 0 1 10.4 0z" fill="currentColor"/>`, "user pins / unpins"),
    svgIcon("lg-ico", `<rect x="2" y="4" width="10" height="8" rx="2" fill="currentColor"/><rect x="6.4" y="1.2" width="1.2" height="3" fill="currentColor"/><circle cx="5" cy="8" r="1" fill="var(--surface)"/><circle cx="9" cy="8" r="1" fill="var(--surface)"/>`, "agent pins / unpins"));
  const stage = el("div", { class: "viz-stage", tabindex: 0, role: "group",
    "aria-label": "Rolling context animation. Space plays or pauses, left and right arrows step one model call." },
    el("div", { class: "viz-canvas-wrap" }, canvas), legend,
    el("p", { class: "viz-keys" }, el("kbd", { text: "Space" }), " play/pause · ", el("kbd", { text: "←" }), " ", el("kbd", { text: "→" }), " step one call"));

  // ---- counters
  const tile = (label, cls = "") => {
    const v = el("div", { class: "tile-v" }), sub = el("div", { class: "tile-s" });
    return [el("div", { class: `tile ${cls}` }, el("div", { class: "tile-l", text: label }), v, sub), v, sub];
  };
  const [tTurn, vTurn, sTurn] = tile("Turn · call");
  const [tH, vH, sH] = tile("History H (before this turn)");
  const [tCtx, vCtx, sCtx] = tile("Context read this call");
  const [tTok, vTok, sTok] = tile("Cumulative input tokens", "tile-wide");
  const [tCost, vCost, sCost] = tile("Cumulative $ (context reread)", "tile-wide");
  const [tHs, vHs, sHs] = tile("Breakeven H*");
  const [tX, vX, sX] = tile("Per-turn crossover");
  const [tBE, vBE, sBE] = tile("Cumulative breakeven");
  const [tPin, vPin, sPin] = tile("Pinned files (never evicted)");
  const counters = el("div", { class: "viz-counters" }, tTurn, tH, tCtx, tPin, tTok, tCost, tHs, tX, tBE);
  const live = el("div", { class: "sr-only", "aria-live": "polite", "aria-atomic": "true" });

  // ---- params
  const inputs = {};
  const fields = PARAM_UI.map(([key, label, fmtV]) => {
    const r = RANGES[key];
    const inp = el("input", { type: "range", id: id(key), min: r.min, max: r.max, step: r.step, value: params[key] });
    const out = el("output", { for: id(key), class: "mono" });
    inputs[key] = { inp, out, fmtV };
    inp.addEventListener("input", () => { params[key] = +inp.value; applyParams(); });
    return el("div", { class: "field" }, el("div", { class: "field-top" }, el("label", { for: id(key), text: label }), out), inp);
  });
  const seg = (name, legendTxt, opts) => {
    const fs = el("fieldset", { class: "seg" }, el("legend", { text: legendTxt }));
    const box = el("div", { class: "seg-opts" });
    for (const [value, label] of opts) {
      const rid = id(`${name}-${value}`);
      const inp = el("input", { type: "radio", name: id(name), id: rid, value, checked: params[name] === value });
      inp.addEventListener("change", () => { params[name] = value; applyParams(); });
      box.append(inp, el("label", { for: rid, text: label }));
      (inputs[name] ||= { radios: [] }).radios.push(inp);
    }
    fs.append(box); return fs;
  };
  const bPaper = el("button", { class: "btn", type: "button" }, "Paper preset");
  const bDefaults = el("button", { class: "btn btn-ghost", type: "button" }, "Defaults");
  const paramsPanel = el("form", { class: "viz-params", "aria-label": "Model parameters", onsubmit: (ev) => ev.preventDefault() },
    el("div", { class: "params-head" }, el("h3", { text: "Parameters" }), el("div", { class: "btn-row" }, bPaper, bDefaults)),
    el("p", { class: "params-note" }, "p", el("sub", { text: "in" }), " fixed at $2.00 / 1M (grok-4.7 list, read 4 Dec 2026); p", el("sub", { text: "cached" }), " = p", el("sub", { text: "in" }), " / r."),
    seg("variant", "Window caching", [["realistic", "Realistic (cached in-turn)"], ["pessimistic", "Pessimistic (never cached)"]]),
    seg("baselineCache", "Baseline cache", [["warm", "Warm"], ["cold", "Cold first call"]]),
    el("div", { class: "fields" }, fields));

  // ---- chart
  const chartCanvas = el("canvas", { class: "viz-canvas chart-canvas", role: "img", "aria-label": "Cumulative cost chart: full history versus rolling window over turns." });
  const cTok = el("input", { type: "radio", name: id("cm"), id: id("cm-t"), value: "tokens", checked: true });
  const cUsd = el("input", { type: "radio", name: id("cm"), id: id("cm-c"), value: "cost" });
  const tableBox = el("div", { class: "table-wrap" });
  const chartBox = el("div", { class: "viz-chart" },
    el("div", { class: "chart-head" },
      el("h3", { text: "Cumulative, whole session" }),
      el("div", { class: "chart-legend" },
        el("span", { class: "lg" }, el("i", { class: "sw sw-line-base", "aria-hidden": "true" }), "Full history (baseline)"),
        el("span", { class: "lg" }, el("i", { class: "sw sw-line-win", "aria-hidden": "true" }), "Rolling window manager")),
      el("fieldset", { class: "seg seg-small" }, el("legend", { class: "sr-only", text: "Chart metric" }),
        el("div", { class: "seg-opts" }, cTok, el("label", { for: id("cm-t"), text: "Tokens" }), cUsd, el("label", { for: id("cm-c"), text: "$" })))),
    el("div", { class: "viz-canvas-wrap" }, chartCanvas),
    el("details", { class: "chart-table" }, el("summary", { text: "Show the numbers as a table" }), tableBox));

  root.append(transport,
    el("div", { class: "viz-main" }, el("div", { class: "viz-left" }, stage, counters), paramsPanel),
    chartBox, live);

  const scene = new LaneScene(canvas, player);
  const chart = new ChartScene(chartCanvas, player);
  player.onEventStart = (e, vis) => scene.eventStarted(e, vis);

  // ---- updates
  let lastDom = 0, lastLive = 0;
  const turnTxt = (x) => (x ? `turn ${x}` : `not within ${player.sim.params.n} turns`);
  function updateCounters(force = false) {
    const t = performance.now();
    if (!force && t - lastDom < 80) return;
    lastDom = t;
    const sim = player.sim, p = sim.params, e = player.event, c = player.cum();
    vTurn.textContent = `${e.turn} / ${p.n} · ${e.call + 1}/${e.calls}`;
    sTurn.textContent = e.retrieval ? (e.call === 0 ? "window: model decides to search" : e.call === 1 ? "window: reads retrieved R; baseline idle" : "tool loop after retrieval")
      : e.evicting ? (e.call === 0 ? "window evicts oldest turn; first call fresh" : "tool call, window cached in-turn") : "everything still fits in W";
    if (p.variant === "pessimistic" && e.evicting && e.call > 0 && !e.retrieval) sTurn.textContent = "tool call, window never cached (pessimistic)";
    const plan = scene.pinPlan, pinEv = plan.byTurn.get(e.turn);
    if (pinEv && e.call === 0) sTurn.textContent = badgeText(pinEv);
    const nPinned = (plan.stateAt[e.turn] || []).length, nGone = plan.unpinnedAt[e.turn] || 0;
    vPin.textContent = `${nPinned} files · U ≈ ${fmtShort(p.U)}`;
    sPin.textContent = `${e.evicting ? "sent on every call" : "in the window for now"}${nGone ? ` · ${nGone} unpinned → history` : ""}`;
    vH.textContent = `${fmtTok(e.H)} tok`;
    sH.textContent = e.evicting ? `${fmtTok(e.H - p.W)} tok evicted & embedded` : `${fmtTok(p.W - e.H)} tok of room left in W`;
    vCtx.innerHTML = "";
    vCtx.append(el("span", { class: "c-base", text: e.base ? fmtShort(e.base.tok) : "idle" }), " vs ", el("span", { class: "c-win", text: fmtShort(e.win.tok) }));
    sCtx.textContent = `baseline vs window${e.evicting ? ` (W+U${e.R && e.call >= 1 ? "+R" : ""})` : ""}`;
    const sv = (b, w) => (b ? (b - w) / b : 0);
    vTok.innerHTML = ""; vTok.append(el("span", { class: "c-base", text: fmtShort(c.bTok) }), " → ", el("span", { class: "c-win", text: fmtShort(c.wTok) }));
    const st = sv(c.bTok, c.wTok), sc = sv(c.bCost, c.wCost);
    sTok.textContent = `saved ${pctTxt(st)}  ·  full session: ${pctTxt(sim.totals.tokSaved)}`;
    vCost.innerHTML = ""; vCost.append(el("span", { class: "c-base", text: money(c.bCost) }), " → ", el("span", { class: "c-win", text: money(c.wCost) }));
    sCost.textContent = `${sc >= 0 ? "saved" : "extra"} ${pctTxt(Math.abs(sc))}  ·  full session: ${sim.totals.costSaved >= 0 ? "saved" : "extra"} ${pctTxt(Math.abs(sim.totals.costSaved))}`;
    vHs.textContent = `${fmtTok(sim.hStar)} tok`;
    sHs.textContent = p.baselineCache === "cold"
      ? (p.variant === "pessimistic" ? "cold: (W+U)(1+k)r/(r+k)" : "cold: ≈ W+U, wins as soon as it evicts")
      : p.variant === "pessimistic" ? "(W+U)·r" : "(W+U)(r+k)/(1+k)";
    vX.textContent = sim.crossover ? `turn ${sim.crossover}` : "—";
    sX.textContent = sim.crossover ? `H = ${fmtTok(sim.turns[sim.crossover - 1].H)}; eviction from turn ${sim.evictStart}` : sim.evictStart ? turnTxt(null) : "window never evicts";
    vBE.textContent = sim.breakeven ? `turn ${sim.breakeven}` : "—";
    sBE.textContent = sim.breakeven ? "cumulative window $ ≤ baseline $" : turnTxt(null);
    scrub.value = e.turn; scrubOut.textContent = `${e.turn} / ${p.n}`;
    if (MEDIA) Object.assign(root.dataset, { turn: e.turn, turns: p.n, tokSaved: st, costSaved: sc, tokTotal: sim.totals.tokSaved, costTotal: sim.totals.costSaved, evictStart: sim.evictStart, breakeven: sim.breakeven, done: player.atEnd ? 1 : 0 });
    const playing = player.playing;
    bPlay.textContent = playing ? "❚❚ Pause" : player.atEnd ? "↻ Replay" : "▶ Play";
    bPlay.setAttribute("aria-label", playing ? "Pause" : "Play");
    if (force || (playing && t - lastLive > 5000)) {
      lastLive = t;
      live.textContent = `Turn ${e.turn} of ${p.n}, call ${e.call + 1} of ${e.calls}. Input tokens: baseline ${fmtShort(c.bTok)}, window ${fmtShort(c.wTok)}, ${pctTxt(st)} saved. Cost: baseline ${money(c.bCost)}, window ${money(c.wCost)}.`;
    }
  }
  function buildTable() {
    const sim = player.sim, n = sim.params.n, step = n > 200 ? 20 : 10;
    const rows = [];
    for (let i = step; i <= n; i += step) rows.push(sim.turns[i - 1]);
    if (rows[rows.length - 1].i !== n) rows.push(sim.turns[n - 1]);
    tableBox.innerHTML = "";
    tableBox.append(el("table", {},
      el("thead", {}, el("tr", {}, ["Turn", "H", "Baseline tokens", "Window tokens", "Baseline $", "Window $", "$ saved"].map((h) => el("th", { scope: "col", text: h })))),
      el("tbody", {}, rows.map((r) => el("tr", {},
        el("td", { text: r.i }), el("td", { text: fmtTok(r.H) }), el("td", { text: fmtTok(r.cum.bTok) }), el("td", { text: fmtTok(r.cum.wTok) }),
        el("td", { text: money(r.cum.bCost) }), el("td", { text: money(r.cum.wCost) }),
        el("td", { text: pctTxt((r.cum.bCost - r.cum.wCost) / r.cum.bCost) }))))));
  }
  function syncInputs() {
    for (const [key, o] of Object.entries(inputs)) {
      if (o.radios) o.radios.forEach((r) => { r.checked = r.value === params[key]; });
      else { o.inp.value = params[key]; o.out.textContent = o.fmtV(params[key]); }
    }
    scrub.max = params.n;
  }
  let tableTimer = 0;
  function applyParams() {
    player.setParams(params);
    scene.clearFx();
    syncInputs();
    clearTimeout(tableTimer); tableTimer = setTimeout(buildTable, 200);
    updateCounters(true); drv.kick();
  }

  const drv = new Driver(root, {
    onFrame(dt) {
      player.advance(dt);
      scene.draw(drv.colors); chart.draw(drv.colors);
      updateCounters(!player.playing);
      return player.playing || scene.busy;
    },
  });

  // ---- wiring
  const togglePlay = () => {
    if (player.playing) player.playing = false;
    else { if (player.atEnd) { player.reset(); scene.clearFx(); } player.playing = true; }
    updateCounters(true); drv.kick();
  };
  const step = (d) => { player.step(d); updateCounters(true); drv.kick(); };
  bPlay.addEventListener("click", togglePlay);
  bBack.addEventListener("click", () => step(-1));
  bFwd.addEventListener("click", () => step(1));
  bReset.addEventListener("click", () => { player.reset(); scene.clearFx(); updateCounters(true); drv.kick(); });
  speedSel.addEventListener("change", () => { player.speed = +speedSel.value; });
  scrub.addEventListener("input", () => { player.jumpToTurn(+scrub.value); scene.clearFx(); updateCounters(true); drv.kick(); });
  bPaper.addEventListener("click", () => { params = { ...PAPER_PRESET }; applyParams(); });
  bDefaults.addEventListener("click", () => { params = { ...DEFAULTS }; applyParams(); });
  for (const r of [cTok, cUsd]) r.addEventListener("change", () => { chart.mode = r.value; drv.kick(); });
  chartCanvas.addEventListener("pointermove", (ev) => {
    const rect = chartCanvas.getBoundingClientRect();
    chart.hover = chart.turnAt(ev.clientX - rect.left); drv.kick();
  });
  chartCanvas.addEventListener("pointerleave", () => { chart.hover = null; drv.kick(); });

  const onKey = (ev) => {
    const tag = ev.target.tagName;
    if (/^(INPUT|SELECT|TEXTAREA|BUTTON|SUMMARY|A)$/.test(tag) || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (ev.key === " " || ev.code === "Space") { ev.preventDefault(); togglePlay(); }
    else if (ev.key === "ArrowRight") { ev.preventDefault(); step(1); }
    else if (ev.key === "ArrowLeft") { ev.preventDefault(); step(-1); }
  };
  (globalKeys ? document : root).addEventListener("keydown", onKey);

  observeWidth(canvas.parentElement, (w) => { scene.resize(w); drv.kick(); });
  observeWidth(chartCanvas.parentElement, (w) => { chart.resize(w); drv.kick(); });
  syncInputs(); buildTable(); updateCounters(true); drv.kick();
  return { player };
}
