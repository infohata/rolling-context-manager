# Rolling context manager

**Pin what matters. Evict the rest. Never compact.**

Pinned context files and LRU eviction into a searchable history make compaction unnecessary for long-running agents:

- **Pinned context files** hold the goal, the constraints and the key decisions. Each is small, overwritten on change and timestamped. They are always in context and **never evicted**.
- **Pinning works from both sides.** The user pins and unpins. The agent pins, unpins and implicitly forgets: unpinned items age out via LRU into the searchable history, so even "forgotten" items stay recoverable. How eagerly the agent pins or forgets is a line in its instructions (a "pinning policy").
- **Everything else** (raw turns, tool results) lives in a rolling window and is **LRU-evicted into an embedded, searchable history** (proposed for chat turns). The model pulls back exactly what it needs, verbatim, with a `search_history(query, k)` tool call.
- **The claim** (the author's, from experience, not a benchmark): this avoids compaction's problems, namely forgotten constraints, lost details, lost reasons ("why we decided X") and summary-of-summary drift. What runs today in the author's own production assistant (a knowledge base with an AI agent doing knowledge management, on a small Gemini Flash Lite class model): the agent writes its own markdown notes, links them to knowledge objects and pins or unpins them (the user can pin too); notes and knowledge objects live in an LRU-evicted context bank where pinned ones are kept; chat uses a short count-based window (newest 20 messages); there is no compaction anywhere; embedded semantic search covers knowledge content. Pinning chat turns and recalling evicted chat turns by search are **proposed next steps**, not yet built.

  *Tuning in practice (the author's empirical tuning, not a benchmark):* the context bank holds 50 items with at most 25 pinned. In local tests 5 items was too small (only 2–3 pins), 20 was marginal (up to 10 pinned, 10–20 rotating, just enough for one search returning 10 results), 50 was usable (up to 25 pinned, 25–50 rotating), and 100 can fill about 100k tokens on its own when saturated.
- **And it is cheaper:** in a rough model it cuts input tokens by 60%+ on long sessions.

A concept paper with an interactive model, by Kęstutis Januškevičius ([@infohata](https://x.com/infohata)), 8 Dec 2026.

- **Live site:** https://infohata.github.io/rolling-context-manager/
- **Full-screen visualisation:** https://infohata.github.io/rolling-context-manager/visualization.html
- **Announcement on X:** https://x.com/i/status/2130350635455218020

## What's here

A harness layer decides what enters the model's context on each turn. Instead of the full raw history it sends:

1. **pinned context files** U (goal, constraints, decisions), never evicted,
2. **a rolling window** of the last raw turns (W tokens),
3. **retrieval on demand**: evicted turns are embedded (vector and, optionally, BM25 hybrid search) and exposed as a `search_history(query, k)` tool, so eviction loses nothing.

The original paper's running summary and compactor are kept for completeness, as optional and legacy in this design. The animation shows the pinned files as a separate, persistent region, with user and agent pin/unpin events (illustrative only: U is modelled as a constant average).

The paper covers the architecture, fit for Grok, token and cost maths (breakeven history H* under realistic and pessimistic caching, cold caches), hallucination effects, trade-offs against other approaches, and an eval plan. It is a **theoretical concept paper**. Prices were read on 4 Dec 2026 and can change. Quality gains are not proven. The success criteria are targets, not results.

### Key numbers from the model (context reread only, n = 200 turns)

| | Paper preset (U = 0, no retrieval) | Defaults (pinned U = 400, f = 20%, R = 500) |
|---|---|---|
| Input tokens, baseline → window | 23.88M → 5.96M (−75.1%) | 23.88M → 6.60M (−72.4%) |
| $ (grok-4.7 rates, r = 4), baseline → window | $11.94 → $5.05 (−57.7%) | $11.94 → $5.51 (−53.9%) |
| H* (realistic) | 14,000 | 14,700 |
| Per-turn crossover / cumulative breakeven | turn 48 / turn 68 | turn 51 / turn 77 |

Run `node tests/model.test.mjs` to reproduce these numbers.

## Files

| Path | What |
|---|---|
| `index.html` | The paper, with an auto-playing hero and the full interactive "See it run" section |
| `visualization.html` | Standalone full-screen interactive version |
| `assets/model.js` | Token/cost model: a pure ES module with no DOM, importable from node |
| `assets/viz.js` | Canvas animation, counters and cumulative chart |
| `assets/site.js` | Theme toggle, worked-examples widget, mounts |
| `assets/style.css` | Styles (light/dark) |
| `tests/model.test.mjs` | Formula, paper-table, preset and invariant tests (no dependencies) |

Plain static HTML/CSS/JS: no build step, no external fonts, CDNs or trackers.

## Run locally

```sh
python3 -m http.server 8000
# open http://localhost:8000/
node tests/model.test.mjs
```

ES modules need an HTTP server. Opening `index.html` via `file://` will not run the scripts.

## How to cite

GitHub's "Cite this repository" button reads [`CITATION.cff`](CITATION.cff). Plain-text form:

> Januškevičius, K. (2026). *Rolling context manager: pin what matters, evict the rest, never compact* (version 0.1.0) [Concept paper and interactive model]. https://github.com/infohata/rolling-context-manager

BibTeX:

```bibtex
@software{januskevicius_rolling_context_manager_2026,
  author  = {Januškevičius, Kęstutis},
  title   = {Rolling context manager: pin what matters, evict the rest, never compact},
  year    = {2026},
  version = {0.1.0},
  url     = {https://github.com/infohata/rolling-context-manager},
  note    = {Concept paper and interactive model. Code: MIT; text: CC BY 4.0}
}
```

No DOI yet (no release has been tagged and Zenodo is not set up). Related work, including the closest prior art, is credited in the paper's [Related work](https://infohata.github.io/rolling-context-manager/#related) section.

## Licences

- **Code** (`assets/*.js`, `tests/`, HTML/CSS markup): MIT, see [LICENSE](LICENSE).
- **Text and content** (the paper, figures, this README): Creative Commons Attribution 4.0 International (CC BY 4.0), see [LICENSE-CONTENT](LICENSE-CONTENT) and https://creativecommons.org/licenses/by/4.0/legalcode.

Copyright © 2026 Kęstutis Januškevičius.
