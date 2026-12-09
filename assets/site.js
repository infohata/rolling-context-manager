// Page wiring: theme toggle, worked-examples widget, visualisation mounts.
import { workedExample, usd, savedLabel, fmtTok } from "./model.js";
import { mountHero, mountFull } from "./viz.js";

// ---- theme toggle (initial value is set by an inline script in <head>)
const root = document.documentElement;
const effectiveTheme = () => root.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
for (const btn of document.querySelectorAll("[data-theme-toggle]")) {
  const label = () => {
    const next = effectiveTheme() === "dark" ? "light" : "dark";
    btn.setAttribute("aria-label", `Switch to ${next} theme`);
    btn.title = `Switch to ${next} theme`;
  };
  btn.addEventListener("click", () => {
    const next = effectiveTheme() === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch { /* private mode */ }
    label();
    document.dispatchEvent(new CustomEvent("themechange"));
  });
  label();
}

// ---- visualisations
for (const n of document.querySelectorAll("[data-viz='hero']")) mountHero(n);
for (const n of document.querySelectorAll("[data-viz='full']")) mountFull(n, { globalKeys: n.hasAttribute("data-global-keys") });

// ---- worked examples (paper section 3)
const we = document.querySelector("[data-worked]");
if (we) {
  const state = { price: "grok", winKey: "8k", variant: "real", kKey: "3" };
  const props = we.querySelector("[data-we-props]");
  const tbody = we.querySelector("[data-we-rows]");
  const svg = we.querySelector("[data-we-chart]");
  const caption = we.querySelector("[data-we-caption]");
  const NS = "http://www.w3.org/2000/svg";
  const s = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };

  function render() {
    const m = workedExample(state);
    props.innerHTML = "";
    for (const [k, v] of [
      ["Breakeven H*", `${fmtTok(m.Hstar)} tokens`],
      ["Rates per 1M", `$${m.pIn.toFixed(2)} input, $${m.pCached.toFixed(2)} cached`],
      ["Window W", fmtTok(m.W)],
      ["Tool calls k", String(m.k)],
    ]) {
      const d = document.createElement("div");
      d.innerHTML = `<dt></dt><dd></dd>`;
      d.firstChild.textContent = k; d.lastChild.textContent = v;
      props.append(d);
    }
    tbody.innerHTML = "";
    for (const r of m.rows) {
      const tr = document.createElement("tr");
      for (const [txt, cls] of [[fmtTok(r.H), ""], [usd(r.full), "num"], [usd(r.win), "num"], [savedLabel(r.saved), r.saved < -0.005 ? "num warn" : "num good"]]) {
        const td = document.createElement("td"); td.textContent = txt; if (cls) td.className = cls; tr.append(td);
      }
      tbody.append(tr);
    }

    // line chart: per-turn reread cost vs history length
    const W = 640, H = 260, L = 58, R = 16, T = 16, B = 34;
    const pw = W - L - R, ph = H - T - B;
    const X = (i) => L + (i / (m.hs.length - 1)) * pw;
    const Y = (v) => T + ph - (v / m.ceiling) * ph;
    svg.innerHTML = "";
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    for (let j = 0; j <= 4; j++) {
      const v = (m.ceiling / 4) * j, y = Y(v);
      svg.append(s("line", { x1: L, x2: W - R, y1: y, y2: y, class: "grid" }));
      svg.append(s("text", { x: L - 8, y: y + 4, "text-anchor": "end", class: "tick" }, usd(v)));
    }
    m.hLabels.forEach((lab, i) => lab && svg.append(s("text", { x: X(i), y: H - 12, "text-anchor": "middle", class: "tick" }, lab)));
    // crossing at H*
    const hx = m.Hstar / 1000 / 25; // index units (25k per step)
    if (hx <= m.hs.length - 1) {
      const x = X(hx);
      svg.append(s("line", { x1: x, x2: x, y1: T, y2: T + ph, class: "marker" }));
      svg.append(s("text", { x: x + 6, y: T + 12, class: "tick strong" }, `H* = ${fmtTok(m.Hstar)}`));
    }
    svg.append(s("polyline", { points: m.fullLine.map((v, i) => `${X(i)},${Y(v)}`).join(" "), class: "ln ln-base" }));
    svg.append(s("line", { x1: X(0), x2: X(m.hs.length - 1), y1: Y(m.winVal), y2: Y(m.winVal), class: "ln ln-win" }));
    m.fullLine.forEach((v, i) => {
      const c = s("circle", { cx: X(i), cy: Y(v), r: 4, class: "pt pt-base" });
      c.append(s("title", {}, `History ${m.hs[i]}k: full history ${usd(v)} per turn, window ${usd(m.winVal)}`));
      svg.append(c);
    });
    svg.setAttribute("aria-label", `Per-turn reread cost against history length. Full history rises from $0 to ${usd(m.fullLine.at(-1))} at 200k tokens; the rolling window is flat at ${usd(m.winVal)}. They cross at H* = ${fmtTok(m.Hstar)} tokens.`);
    caption.textContent = `Lines cross at H* = ${fmtTok(m.Hstar)} tokens.`;
  }

  for (const inp of we.querySelectorAll("input[type=radio]")) {
    inp.addEventListener("change", () => { state[inp.name.replace("we-", "")] = inp.value; render(); });
  }
  render();
}
