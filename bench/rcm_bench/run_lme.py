"""LongMemEval (Wu et al., ICLR 2025; MIT) small subset: fuzzy chat-memory follow-ups.

Each question comes with a ~115K-token haystack of past chat sessions (LongMemEval_S,
cleaned release). The history is replayed into each harness WITHOUT model calls for
the chat turns themselves (they already happened); context management runs as messages
arrive, so the summarize variant pays for its compaction calls while the pin+LRU
variants simply evict. Then the question is asked as a new user turn, and the answer
is judged with LongMemEval's official yes/no judge prompt (the paper uses GPT-4o; we
use the same model under test as judge, a cost shortcut documented in the README).
"""

from __future__ import annotations

import argparse
import json
import random
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import llm
from .agent import VARIANTS, Agent

ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT / "runs"
DATA = Path("/workspace/bench-src/lme/longmemeval_s_cleaned.json")
TYPES = ["single-session-user", "single-session-assistant", "knowledge-update", "multi-session"]

SYSTEM = "You are a helpful assistant in a long-running chat with a returning user."
INSTRUCTION = """Your context holds your past chat sessions with this user, oldest first; each session starts
with its date. Older sessions may no longer be in your context. When the user asks something,
answer from what you know about them and what was said before. Be concise and specific."""
LME_SUMMARY_PROMPT = """Your context window is full and will be reset. Write a summary that lets you continue helping this user from scratch with only the instructions and this summary. Include:
1. Who the user is and what was discussed so far, with session dates.
2. Everything later conversations may need: facts about the user, their preferences, plans, possessions, numbers, names and dates, and specifics you told them, copied exactly.
3. Anything still open.
Do not call any tools. Respond only with the summary."""

# LongMemEval src/evaluation/evaluate_qa.py (MIT), non-abstention templates.
_T_STD = "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only."
_T_KU = "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only."


def select(n_per_type: int, seed: int = 0) -> list[dict]:
    data = json.loads(DATA.read_text())
    rng = random.Random(seed)
    out = []
    for t in TYPES:
        pool = [d for d in data if d["question_type"] == t and not d["question_id"].endswith("_abs")]
        out += rng.sample(pool, n_per_type)
    return out


def judge(q: dict, response: str) -> bool:
    tpl = _T_KU if q["question_type"] == "knowledge-update" else _T_STD
    prompt = tpl.format(q["question"], str(q["answer"]), response)
    r, _ = llm.generate([prompt], system="You are a strict grader.", tag={"run": "lme", "phase": "judge",
                                                                          "qid": q["question_id"]},
                        max_output=16, est_prompt_tokens=len(prompt) // 3)
    return "yes" in (r.text or "").lower()


def run_one(q: dict, variant: str, run_tag: str) -> dict:
    out = RUNS / run_tag / q["question_id"] / variant
    if (out / "row.json").exists():
        return json.loads((out / "row.json").read_text())
    tag = {"run": run_tag, "task": "longmemeval", "qid": q["question_id"]}
    agent = Agent(variant, tag, summary_prompt=LME_SUMMARY_PROMPT, replace_sentence=None)
    t0 = time.time()
    err, reply, ok = None, "", None
    try:
        agent.reset(SYSTEM, INSTRUCTION)
        for date, sess in zip(q["haystack_dates"], q["haystack_sessions"]):
            for i, turn in enumerate(sess):
                text = (f"[Session date: {date}]\n" if i == 0 else "") + turn["content"]
                agent.ingest("user" if turn["role"] == "user" else "assistant", text)
        ingest_stats = dict(agent.stats)
        reply = agent.on_user_turn(f"[Current date: {q['question_date']}]\n{q['question']}")
        ok = judge(q, reply)
    except llm.BudgetExceeded as e:
        err = f"budget: {e}"
        ingest_stats = dict(agent.stats)
    except Exception as e:
        err = f"{type(e).__name__}: {e}\n{traceback.format_exc()[-1500:]}"
        ingest_stats = dict(agent.stats)
    s = agent.stats
    row = {"task": "longmemeval", "qid": q["question_id"], "qtype": q["question_type"], "variant": variant,
           "model": llm.MODEL, "correct": ok, "reply": reply, "gold": q["answer"], "question": q["question"],
           "error": err, "wall_s": round(time.time() - t0, 1),
           "ingest_cost": ingest_stats["cost"], "ingest_calls": ingest_stats["calls"],
           "ask_calls": s["calls"] - ingest_stats["calls"],
           "ask_input_tokens": s["input_tokens"] - ingest_stats["input_tokens"],
           "ask_cached_tokens": s["cached_tokens"] - ingest_stats["cached_tokens"],
           "ask_cost": s["cost"] - ingest_stats["cost"], **s}
    out.mkdir(parents=True, exist_ok=True)
    (out / ("row.json" if not err else "error_row.json")).write_text(json.dumps(row, indent=2, default=str))
    (out / "context_final.json").write_text(json.dumps(agent.context(), indent=1, default=str)[:2_000_000])
    with (RUNS / f"{run_tag}-rows.jsonl").open("a") as f:
        f.write(json.dumps(row, default=str) + "\n")
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", default="lme")
    ap.add_argument("--per-type", type=int, default=4)
    ap.add_argument("--variants", default=",".join(VARIANTS))
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    qs = select(a.per_type)
    if a.limit:
        qs = qs[:a.limit]
    jobs = [(q, v) for q in qs for v in a.variants.split(",")]
    print(f"{len(jobs)} jobs; spent so far ${llm.spent():.3f}", flush=True)
    with ThreadPoolExecutor(a.workers) as ex:
        for row in ex.map(lambda j: run_one(*j, a.run), jobs):
            print(json.dumps({k: row.get(k) for k in ("qid", "qtype", "variant", "correct", "ask_calls",
                                                       "ask_input_tokens", "ingest_cost", "ask_cost", "error")},
                             default=str), flush=True)
    print(f"total spent ${llm.spent():.3f}")


if __name__ == "__main__":
    main()
