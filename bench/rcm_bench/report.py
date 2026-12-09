"""Aggregate run rows into the README results tables (markdown) and a CSV."""

from __future__ import annotations

import csv
import json
from collections import defaultdict
from pathlib import Path

from .agent import VARIANTS

RUNS = Path(__file__).resolve().parents[1] / "runs"
OUT = Path(__file__).resolve().parents[1] / "results"


def latest(path: Path, key) -> dict:
    rows = {}
    if path.exists():
        for line in path.read_text().splitlines():
            r = json.loads(line)
            if r.get("error"):
                rows.setdefault(key(r), r)
                continue
            rows[key(r)] = r
    return rows


def main():
    OUT.mkdir(exist_ok=True)
    md = []
    cb = latest(RUNS / "main-rows.jsonl", lambda r: (r["task"], r["level"], r["seed"], r["variant"]))
    md.append("### ContextBench (official generators, graders and 32K o200k budget; seed 42; 24 queries per instance)\n")
    md.append("| Task | Variant | Accuracy | Lookup / count | Model calls | Avg input tok/call | Cached share | Cost (USD) |")
    md.append("|---|---|---:|---:|---:|---:|---:|---:|")
    csv_rows = []
    for (task, level, seed, v) in sorted(cb, key=lambda k: (k[0], int(k[1][1:]), k[2], VARIANTS.index(k[3]))):
        r = cb[(task, level, seed, v)]
        if r.get("error"):
            md.append(f"| {task} {level} | {v} | not completed (stopped, see README) | | | | | |")
            continue
        rw = r.get("rewards") or {}
        split = f"{rw.get('reward_lookup', 0):.2f} / {rw.get('reward_count', 0):.2f}" if task == "log_triage" else ""
        calls = r["calls"] or 1
        md.append(f"| {task} {level} | {v} | {r['reward']:.2f} | {split} | {r['calls']} | "
                  f"{r['input_tokens'] / calls:,.0f} | {r['cached_tokens'] / max(1, r['input_tokens']):.0%} | {r['cost']:.3f} |")
        csv_rows.append({"task": f"{task} {level}", "seed": seed, "variant": v, "accuracy": r["reward"],
                         "calls": r["calls"], "input_tokens": r["input_tokens"], "cached_tokens": r["cached_tokens"],
                         "output_tokens": r["output_tokens"], "cost_usd": round(r["cost"], 4),
                         "recall_calls": r["recall_calls"], "pin_calls": r["pin_calls"],
                         "compactions": r["compactions"], "terminated_by": r["terminated_by"], "model": r["model"]})
    lme = latest(RUNS / "lme-rows.jsonl", lambda r: (r["qid"], r["variant"]))
    if lme:
        by = defaultdict(list)
        for r in lme.values():
            by[r["variant"]].append(r)
        n_q = len({k[0] for k in lme})
        md.append(f"\n### LongMemEval_S subset ({n_q} questions: 4 each of single-session-user, single-session-assistant, knowledge-update, multi-session)\n")
        md.append("| Variant | Accuracy | SSU | SSA | KU | MS | Avg calls at question | Avg input tok at question | Question cost / q | Ingest (summary) cost / q | Total / q |")
        md.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
        for v in VARIANTS:
            rs = [r for r in by.get(v, []) if not r.get("error")]
            if not rs:
                continue
            acc = lambda xs: (sum(bool(x["correct"]) for x in xs) / len(xs)) if xs else float("nan")
            t = lambda name: acc([x for x in rs if x["qtype"] == name])
            n = len(rs)
            ask_cost = sum(x["ask_cost"] for x in rs) / n
            ing = sum(x["ingest_cost"] for x in rs) / n
            md.append(f"| {v} | {acc(rs):.2f} ({sum(bool(x['correct']) for x in rs)}/{n}) | {t('single-session-user'):.2f} | "
                      f"{t('single-session-assistant'):.2f} | {t('knowledge-update'):.2f} | {t('multi-session'):.2f} | "
                      f"{sum(x['ask_calls'] for x in rs) / n:.1f} | {sum(x['ask_input_tokens'] for x in rs) / n:,.0f} | "
                      f"{ask_cost:.4f} | {ing:.4f} | {ask_cost + ing:.4f} |")
            for x in rs:
                csv_rows.append({"task": "longmemeval", "seed": x["qid"], "variant": v, "accuracy": float(bool(x["correct"])),
                                 "calls": x["calls"], "input_tokens": x["input_tokens"], "cached_tokens": x["cached_tokens"],
                                 "output_tokens": x["output_tokens"], "cost_usd": round(x["cost"], 4),
                                 "recall_calls": x["recall_calls"], "pin_calls": x["pin_calls"],
                                 "compactions": x["compactions"], "terminated_by": x["qtype"], "model": x["model"]})
    led = [json.loads(l) for l in (RUNS / "ledger.jsonl").read_text().splitlines() if l.strip()]
    emb_by = defaultdict(float)
    for x in led:
        if x["kind"] == "embed" and x.get("run") in ("main", "lme", "pilot2"):
            emb_by[(x.get("task"), x.get("level"))] += x["cost"]
    md.append("\nEmbedding spend (gemini-embedding-2-preview, estimated from characters; one disk cache is shared by "
              "the semantic and hybrid variants, so it is listed per task, not per variant): " +
              ", ".join(f"{t} {l or ''}".strip() + f" ${c:.3f}" for (t, l), c in sorted(emb_by.items(), key=str)) + ".")
    gen = [x for x in led if x["kind"] == "generate"]
    emb = [x for x in led if x["kind"] == "embed"]
    md.append(f"\n**Spend (ledger, all calls incl. pilots and judge):** ${sum(x['cost'] for x in led):.2f} total = "
              f"${sum(x['cost'] for x in gen):.2f} generation ({len(gen)} calls, {sum(x['input_tokens'] for x in gen):,} input tokens, "
              f"{sum((x['cached_content_token_count'] or 0) for x in gen):,} cached) + ${sum(x['cost'] for x in emb):.2f} embeddings "
              f"({len(emb)} requests, est.). Models: {sorted({x['model'] for x in led})}.")
    (OUT / "results.md").write_text("\n".join(md) + "\n")
    if csv_rows:
        with (OUT / "results.csv").open("w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(csv_rows[0]))
            w.writeheader()
            w.writerows(csv_rows)
    print("\n".join(md))


if __name__ == "__main__":
    main()
