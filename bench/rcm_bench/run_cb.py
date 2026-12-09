"""Run ContextBench (KV Store, Log Triage) instances through the variants.

Instances come from ContextBench's own generators with the paper's knobs
(clm_exp/configs/paper.yaml levels), then the query phase is subset to keep the
first pass cheap (see SUBSET below). Runs go through ContextBench's own runner
(turn protocol, o200k budget wall, per-turn snapshots) and official graders.
"""

from __future__ import annotations

import argparse
import importlib
import json
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import yaml
from contextbench.runner import run

from . import llm
from .agent import BUDGET, RESERVE, VARIANTS, Agent

ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT / "runs"
CB_CONFIG_URL = "clm_exp/configs/paper.yaml @ RulinShao/ContextBench fb533c1"

# Paper levels of record (copied from clm_exp/configs/paper.yaml at fb533c1).
LEVELS = {
    ("kv_store", "R1000"): dict(records=1000, records_per_chunk=100, value_words=24, queries=24),
    ("kv_store", "R2000"): dict(records=2000, records_per_chunk=100, value_words=24, queries=24),
    ("log_triage", "L1600"): dict(lines=1600, lines_per_batch=14, queries=24),
    ("log_triage", "L3200"): dict(lines=3200, lines_per_batch=27, queries=24),
}
# Query subset: KV keeps the first 12 GETs; Log keeps 6 lookups (qid 0-5) + 6 counts (qid 12-17).
SUBSET = {"kv_store": lambda q: q["qid"] < 12,
          "log_triage": lambda q: q["qid"] < 6 or 12 <= q["qid"] < 18}


def make_instance(family: str, level: str, seed: int) -> Path:
    d = RUNS / "instances" / f"{family}-{level}-seed{seed}-sub12"
    if (d / "meta.json").exists():
        return d
    mod = importlib.import_module(f"contextbench.tasks.{family}.generate")
    res = mod.generate(seed=seed, **LEVELS[(family, level)])
    keep = SUBSET[family]
    kept_q = [q for q in res["queries"] if keep(q)]
    kept_ids = {q["qid"] for q in kept_q}
    chunks, idx = [], 0
    n_q_seen = 0
    for c in res["chunks"]:
        is_query = c["header"].startswith(("get ", "query "))
        if is_query:
            qid = int(c["header"].split()[1])
            if qid not in kept_ids:
                continue
        chunks.append(dict(c, index=idx))
        idx += 1
    res = dict(res, chunks=chunks, queries=kept_q)
    res["meta"] = dict(res["meta"], queries=len(kept_q), n_actions=len(chunks), subset="first-pass-12")
    mod.write_outputs(d, res)
    return d


def run_one(family, level, seed, variant, tag_run):
    inst = make_instance(family, level, seed)
    out = RUNS / tag_run / f"{family}-{level}-s{seed}" / variant
    done = out / "result.json"
    if done.exists():
        return json.loads(done.read_text())
    tag = {"run": tag_run, "task": family, "level": level, "seed": seed}
    agent = Agent(variant, tag)
    meta = json.loads((inst / "meta.json").read_text())
    t0 = time.time()
    try:
        res = run(agent, inst, budget=BUDGET, reserve=RESERVE, out_dir=out, overwrite=True,
                  max_turns=meta["n_actions"] * 3)
        err = None
    except llm.BudgetExceeded as e:
        res, err = {"reward": None}, f"budget: {e}"
    except Exception as e:
        res, err = {"reward": None}, f"{type(e).__name__}: {e}\n{traceback.format_exc()[-1500:]}"
    row = {"task": family, "level": level, "seed": seed, "variant": variant, "model": llm.MODEL,
           "reward": res.get("reward"), "terminated_by": res.get("terminated_by"),
           "n_turns": res.get("n_turns"), "peak_tokens": res.get("peak_tokens"),
           "rewards": res.get("rewards"), "error": err, "wall_s": round(time.time() - t0, 1),
           **agent.stats}
    out.mkdir(parents=True, exist_ok=True)
    (out / ("result_row.json" if err else "row.json")).write_text(json.dumps(row, indent=2, default=str))
    with (RUNS / f"{tag_run}-rows.jsonl").open("a") as f:
        f.write(json.dumps(row, default=str) + "\n")
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", default="cb")
    ap.add_argument("--cells", required=True, help="e.g. kv_store:R1000 log_triage:L1600")
    ap.add_argument("--seeds", default="42")
    ap.add_argument("--variants", default=",".join(VARIANTS))
    ap.add_argument("--workers", type=int, default=6)
    a = ap.parse_args()
    jobs = [(c.split(":")[0], c.split(":")[1], int(s), v)
            for c in a.cells.split() for s in a.seeds.split(",") for v in a.variants.split(",")]
    for fam, lvl, seed, _ in jobs:  # generate instances before threading (avoid write races)
        make_instance(fam, lvl, seed)
    print(f"{len(jobs)} jobs; spent so far ${llm.spent():.3f}", flush=True)
    with ThreadPoolExecutor(a.workers) as ex:
        for row in ex.map(lambda j: run_one(*j, a.run), jobs):
            print(json.dumps({k: row.get(k) for k in ("task", "level", "seed", "variant", "reward", "terminated_by",
                                                       "calls", "input_tokens", "cached_tokens", "cost", "error")},
                             default=str), flush=True)
    print(f"total spent ${llm.spent():.3f}")


if __name__ == "__main__":
    main()
