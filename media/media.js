// Drives the media layouts (share clips and the link-preview card): HTML lane
// labels, autoplay with a speed schedule, big savings numbers, milestone toasts
// and the end card. Needs ?media=1 (read by assets/viz.js).
//   ?turn=N          static frame at turn N (preview card)
//   ?sched=1:8,20:4  play; from turn 1 at 8×, from turn 20 at 4×, ...
//   ?speed=N         play at a constant speed
// All timing uses performance.now() / requestAnimationFrame, so a recorder with
// a fake clock captures it deterministically (no CSS transitions).
const q = new URLSearchParams(location.search);
const $ = (s) => document.querySelector(s);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const body = document.body;

// ---- lane labels: aligned to the lane centres published by the canvas
function placeLabels() {
  const c = $(".lanes canvas"), rail = $(".rail");
  if (!c?.dataset.rows || !rail) return;
  const rows = JSON.parse(c.dataset.rows);
  const off = c.getBoundingClientRect().top - rail.getBoundingClientRect().top;
  for (const lab of rail.querySelectorAll("[data-row]")) lab.style.top = `${off + rows[lab.dataset.row]}px`;
}
document.addEventListener("mediarows", () => requestAnimationFrame(placeLabels));

const pct = (x) => {
  const r = Math.round(x * 100);
  return r === 0 ? "0%" : `${r > 0 ? "−" : "+"}${Math.abs(r)}%`;
};
function setSave(id, x) {
  const n = document.getElementById(id);
  if (!n) return;
  n.textContent = pct(x);
  n.closest(".save")?.classList.toggle("extra", Math.round(x * 100) < 0);
}

function boot() {
  const lanes = $(".lanes .viz"), chart = $(".chartp .viz");
  const views = [lanes, chart];
  const d = chart.dataset;
  placeLabels();
  const fill = (final) => {
    $("#tp").textContent = d.turn;
    setSave("sv-tok", +(final ? d.tokTotal : d.tokSaved));
    setSave("sv-usd", +(final ? d.costTotal : d.costSaved));
    for (const n of document.querySelectorAll("[data-final=tok]")) n.textContent = pct(+d.tokTotal);
    for (const n of document.querySelectorAll("[data-final=usd]")) n.textContent = pct(+d.costTotal);
  };

  // ---- static frame (preview card)
  if (q.has("turn")) {
    for (const s of document.querySelectorAll("input[id^=scrub]")) { s.value = q.get("turn"); s.dispatchEvent(new Event("input", { bubbles: true })); }
    requestAnimationFrame(() => { fill(body.dataset.savings === "total"); body.dataset.ready = "1"; });
    return;
  }

  // ---- playback
  const sched = (q.get("sched") || `1:${q.get("speed") || 8}`).split(",").map((x) => x.split(":").map(Number)).sort((a, b) => a[0] - b[0]);
  const speedFor = (turn) => sched.filter(([t]) => turn >= t).at(-1)?.[1] ?? sched[0][1];
  let speed = 0;
  const setSpeed = (s) => {
    if (s === speed) return;
    speed = s;
    for (const sel of document.querySelectorAll("select[id^=speed]")) { sel.value = String(s); sel.dispatchEvent(new Event("change", { bubbles: true })); }
  };
  setSpeed(speedFor(1));
  for (const v of views) v.querySelector('button[aria-label="Play"]')?.click();

  const toast = $(".toast"), end = $(".endcard");
  const miles = [
    { turn: +d.evictStart, title: `Eviction starts · turn ${d.evictStart}`, sub: "oldest turns move to searchable history" },
    { turn: +d.breakeven, title: `Breakeven · turn ${d.breakeven}`, sub: "cumulative cost drops below full history" },
  ];
  const toastMs = +(q.get("toast") || 2600);
  let shown = null, endT0 = 0;
  const tick = () => {
    const t = performance.now(), turn = +d.turn;
    setSpeed(speedFor(turn));
    fill(false);
    const m = miles.find((x) => !x.done && turn >= x.turn);
    if (m && toast) {
      m.done = true; shown = { t0: t };
      toast.querySelector("b").textContent = m.title;
      toast.querySelector("span").textContent = m.sub;
    }
    if (toast) {
      const k = shown ? Math.min(clamp((t - shown.t0) / 200), clamp((shown.t0 + toastMs - t) / 300)) : 0;
      toast.style.opacity = k; toast.style.translate = `0 ${(1 - k) * 12}px`;
    }
    if (d.done === "1" && end) {
      if (!endT0) { endT0 = t; body.dataset.done = "1"; }
      end.style.opacity = clamp((t - endT0 - 250) / 450);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// both visualisations are mounted by site.js; start once they have published state
const wait = () => ($(".chartp .viz")?.dataset.turn && $(".lanes canvas")?.dataset.rows ? setTimeout(boot, +(q.get("delay") || 500)) : requestAnimationFrame(wait));
wait();
