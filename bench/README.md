# First-pass benchmark: pin + LRU + recall vs summarize + grep

A small, cheap first measurement of the rolling-context-manager idea (pinned context, LRU eviction, recall by search
instead of compaction) against a GrepMem-style baseline (summarize + `grep_history`), on the same model and the same
working-context budget. **Small samples, one seed: directional only.** Run on 9 Dec 2026.

- Model under test (every variant, every call, also the LongMemEval judge): **`gemini-3.5-flash-lite`** on Vertex AI
  (`global` endpoint, project `teisutis`, `thinking_level="low"`). No fallback to 3.1 was needed.
- Embeddings: **`gemini-embedding-2-preview`** on Vertex (`us-central1`; it is not served on `global`), 768 dimensions.
- Total spend: **$12.87** (ledger of every call, pilots and the stopped runs included), under the $15 cap.

## Variants

All variants share the model, prompts, a 32,768-token budget with a 2,048 reserve (ContextBench's wall), a management
threshold of 28,672 tokens (GrepMem's `COMPACT_AT`), up to 8 model calls per user turn, and the same lossless history log.

| Variant | Working context | Tools |
|---|---|---|
| `full_trunc` | everything; over the threshold the oldest messages are dropped (task instructions included) | none |
| `summary_grep` | GrepMem-style: over the threshold the model writes a summary (GrepMem's prompt) and the context restarts from instructions + summary + the current operation | `grep_history`, after the first compaction (as in GrepMem) |
| `pin_lru` | pinned region (system prompt + task instructions as the user pin + agent notes) + unpinned messages, least recently used evicted first | `pin_note`, `unpin` |
| `pin_lru_grep` | as `pin_lru` | + `grep_history` (regex, `count=true`) |
| `pin_lru_sem` | as `pin_lru` | + `search_history` (dense retrieval) |
| `pin_lru_hybrid` | as `pin_lru` | + `search_history` (BM25 + dense, reciprocal rank fusion) |

Design choices (all in `rcm_bench/`):

- **Eviction with hysteresis.** Over 28,672 tokens, LRU and truncation evict down to 20,480. This keeps the prompt prefix
  stable for several calls, so Vertex implicit caching can hit. Messages from the turn in progress are never evicted.
- **LRU "use".** A message is used when it enters the context or when a search returns it while it is still in context.
  Recalled text comes back as a new tool result, so it is the newest item.
- **Pins.** The agent's `pin_note(text)` writes a verbatim note into a pinned section of the system prompt, capped at
  4,096 tokens, and `unpin(id)` removes it. This mirrors teisutis's pinned notes. Agents cannot pin existing messages in
  this version.
- **History log.** Every op, reply and pin call is logged line by line. Recall outputs are not logged, as in GrepMem.
  All recall tools search the full log, not only what was evicted. Result payloads are capped at 6,000 characters for
  every tool (GrepMem's default).
- **grep** is our own implementation with GrepMem's interface: case-insensitive regex, `max_matches`, `context_lines`,
  `count`. **Semantic search** embeds chunks of up to 8 lines or 900 characters and does exact cosine top-k in numpy.
  **Hybrid** adds `rank_bm25` and fuses with RRF (k=60). An embedding disk cache is shared across variants.
- **Token accounting.** The budget uses o200k_base (ContextBench's counter). Costs use Gemini's own `usage_metadata`.
  Every call logs input tokens, `cached_content_token_count`, output and thinking tokens, latency and cost to
  `runs/ledger.jsonl`, and a hard cap is checked before each call.
- **Prices.** Vertex list prices from https://cloud.google.com/vertex-ai/generative-ai/pricing, read 9 Dec 2026:
  3.5 Flash-Lite $0.30 input, $0.03 cached input and $2.50 output per 1M tokens; Embedding 2 $0.20 per 1M text tokens.
  Embedding 2 returns no token count, so its cost is estimated at 4 characters per token.
- **Harness notes.** Each harness replaces ContextBench's "no tools" sentence with one neutral sentence saying what
  happens to its context. GrepMem's own note is used verbatim for `summary_grep`. No strategy hints are given.

## Tasks

1. **ContextBench** (Apache-2.0, [RulinShao/ContextBench](https://github.com/RulinShao/ContextBench) at `fb533c1`, the
   revision GrepMem pins). The package is installed, not vendored. We use its generators with the paper's level knobs,
   its runner (turn protocol, o200k budget wall, per-turn snapshots) and its official graders. Instances are
   **KV Store R1000** (P≈1.5) and **R2000** (P≈3.0), and **Log Triage L1600** (P≈2.2, half lookups, half counts), all
   with seed 42 and the full 24 queries.
2. **LongMemEval_S** (MIT, [xiaowu0162/LongMemEval](https://github.com/xiaowu0162/LongMemEval), the `cleaned` release)
   for fuzzy chat-memory follow-ups. Each question has a haystack of about 115K tokens over about 50 past sessions. We
   sampled 16 questions with seed 0: 4 each of single-session-user, single-session-assistant, knowledge-update and
   multi-session, with no abstention items. The past sessions are replayed into each harness without model calls,
   since those turns already happened. Context management runs as messages arrive, so `summary_grep` pays for its
   compaction calls (3 per question). Then the question is asked with its date. Grading uses LongMemEval's official
   yes/no judge prompt, with **gemini-3.5-flash-lite as judge** (the paper uses GPT-4o).

## Results

### ContextBench (seed 42, 24 queries per instance)

| Task | Variant | Accuracy | Lookup / count | Model calls | Avg input tok/call | Cached share | Cost (USD) |
|---|---|---:|---:|---:|---:|---:|---:|
| KV R1000 | full_trunc | 0.00 | | 22 | 18,628 | 73% | 0.043 |
| KV R1000 | summary_grep | **1.00** | | 35 | 22,751 | 77% | 0.077 |
| KV R1000 | pin_lru | 0.25 | | 32 | 19,787 | 51% | 0.108 |
| KV R1000 | pin_lru_grep | **1.00** | | 41 | 20,253 | 87% | 0.058 |
| KV R1000 | pin_lru_sem | 0.58 | | 96 | 23,034 | 76% | 0.216 |
| KV R1000 | pin_lru_hybrid | 0.92 | | 45 | 20,647 | 62% | 0.127 |
| KV R2000 | full_trunc | 0.00 | | 32 | 19,445 | 63% | 0.082 |
| KV R2000 | summary_grep | 0.92 | | 44 | 21,063 | 77% | 0.088 |
| KV R2000 | pin_lru | 0.25 | | 39 | 21,550 | 57% | 0.126 |
| KV R2000 | pin_lru_grep | 0.92 | | 56 | 17,959 | 60% | 0.143 |
| KV R2000 | pin_lru_sem | 0.42 | | 104 | 22,144 | 59% | 0.335 |
| KV R2000 | pin_lru_hybrid | **1.00** | | 77 | 19,727 | 46% | 0.275 |
| Log L1600 | full_trunc | 0.00 | 0.00 / 0.00 | 128 | 27,147 | 90% | 0.211 |
| Log L1600 | summary_grep | **1.00** | 1.00 / 1.00 | 143 | 19,434 | 86% | 0.201 |
| Log L1600 | pin_lru | not completed* | | 546 | 27,491 | 30% | 3.64* |
| Log L1600 | pin_lru_grep | **1.00** | 1.00 / 1.00 | 151 | 25,720 | 85% | 0.282 |
| Log L1600 | pin_lru_sem | 0.25 | 0.50 / 0.00 | 411 | 26,896 | 39% | 2.194 |
| Log L1600 | pin_lru_hybrid | not completed* | | 314 | 26,219 | 29% | 1.95* |

\* These were stopped by hand to protect the cap. Both were still in the log-ingestion phase (92 and 103 of 115
batches) and no query had been asked yet. Calls and cost cover both attempts, one of which was killed by a hang. In
both runs the agent was **pinning whole log batches into notes and unpinning old ones on every turn**, which is the
failure mode discussed below.

### LongMemEval_S subset (16 questions; SSU single-session-user, SSA single-session-assistant, KU knowledge-update, MS multi-session; 4 each)

| Variant | Accuracy | SSU | SSA | KU | MS | Calls at question | Input tok at question | Cost / q, question | Cost / q, ingest (summaries) | Total / q |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| full_trunc | 0.19 (3/16) | 0.00 | 0.50 | 0.25 | 0.00 | 1.0 | 26,384 | 0.0093 | 0 | 0.0093 |
| summary_grep | 0.69 (11/16) | 0.75 | 0.50 | 1.00 | 0.50 | 2.4 | 55,329 | 0.0097 | 0.0445 | 0.0542 |
| pin_lru | 0.31 (5/16) | 0.25 | 0.75 | 0.25 | 0.00 | 1.0 | 26,810 | 0.0092 | 0 | 0.0092 |
| pin_lru_grep | 0.62 (10/16) | 0.75 | 1.00 | 0.50 | 0.25 | 2.5 | 66,547 | 0.0129 | 0 | 0.0129 |
| pin_lru_sem | 0.69 (11/16) | 1.00 | 1.00 | 0.50 | 0.25 | 2.4 | 62,060 | 0.0111 | 0 | 0.0111 |
| pin_lru_hybrid | **0.88 (14/16)** | 1.00 | 1.00 | 0.75 | 0.75 | 2.0 | 52,238 | 0.0108 | 0 | 0.0108 |

LongMemEval embedding spend was about $0.65, or about $0.04 per question, shared by `pin_lru_sem` and `pin_lru_hybrid`
and not included above. Compared question by question, `pin_lru_sem` and `pin_lru_grep` differ on only one question
(semantic search got it right). `pin_lru_hybrid` beats `pin_lru_grep` on 4 questions and loses none, which is a sign
test p≈0.125 and so not significant.

Per-run rows are in `results/results.csv` and the generated tables are in `results/results.md`.

### Spend

| Bucket | USD |
|---|---:|
| ContextBench runs reported above (incl. the two stopped runs, $5.59) | 10.18 |
| ContextBench pilot (KV R1000, 12-query subset, discarded) | 0.13 |
| LongMemEval (generation, judge and embeddings) | 2.56 |
| **Total** | **12.87** |

## What the data says (directional, n is small)

- **Semantic vs grep on fuzzy follow-ups.** On LongMemEval, pure semantic search is level with grep: 11/16 vs 10/16, a
  one-question difference. Semantic does better on single-session-user questions and no better on knowledge-update and
  multi-session ones. **Hybrid (BM25 + embeddings) is the best variant: 14/16**, ahead of grep on 4 questions and behind
  on none, at the lowest question-time token use of the recall variants. On exact-identifier tasks the picture flips.
  Pure semantic search misses keys and request ids (KV 0.58 and 0.42 against 1.00 and 0.92 for grep), and it cannot
  count (Log counts 0.00). Hybrid recovers the exact matches (KV 0.92 and 1.00). So the data supports
  "search beats grep on fuzzy follow-ups" only in the hybrid form. It does not support pure embeddings as a
  replacement for grep.
- **Pin + LRU vs summarize.** With grep on both sides, accuracy is the same on every ContextBench instance
  (1.00/1.00, 0.92/0.92, 1.00/1.00) and within one question on LongMemEval (10 vs 11 of 16).
  - **Cost on ContextBench** is mixed. Summaries shrink the average context (19–23K vs 18–26K tokens per call), and on
    Log Triage the summarizer was cheaper ($0.20 vs $0.28).
  - **Cost on LongMemEval** favours pin + LRU by about 4× per question ($0.013 vs $0.054), because it needs no
    compaction calls. Part of that comes from the replay setup, which makes no model calls for past turns.
  - **Without recall, pin + LRU is barely better than truncation** (KV 0.25, LME 5/16). Pins alone don't stand in for
    recall on tasks built so the queried item is unknown in advance.
- **A real failure mode for pins.** Pins live in the system prompt, so every `pin_note`/`unpin` changes the prompt
  prefix and breaks implicit caching (cached share 29–39% vs 77–90% otherwise). When the agent had no good recall tool
  (`pin_lru` and `pin_lru_sem`/`hybrid` on Log Triage), it tried to keep the log by pinning batches and churning notes:
  219 pin calls in one run, 546 calls for 92 operations in another. That cost 10–17× more than grep. Fixes to try next:
  put pins after a cache-stable prefix or append-only, cap pin operations per turn, and state a pinning policy in the
  instructions.

## Caveats

- **Sample size.** One seed. Three ContextBench instances of 24 queries each, and 16 LongMemEval questions. One question
  is 6 points on LongMemEval, so treat every difference here as directional.
- **Untrained model.** These are off-the-shelf results. GrepMem's paper numbers come from an RL-trained Qwen3.5-9B,
  so don't compare against them directly. The numbers in this README are not theirs.
- **Judge.** LongMemEval is judged by the model under test (gemini-3.5-flash-lite), not GPT-4o.
- **Replay.** LongMemEval history is replayed without model calls, so the pin variants never got a chance to pin
  anything during past sessions. That benchmark therefore tests recall, not pinning.
- **Simplifications.** Agent pins are notes, not pinned messages. LRU "use" means arrival or being returned by a
  search. Recall tools search the whole log. The budget is counted in o200k tokens, while billing uses Gemini's
  tokenizer.
- **Incomplete runs.** Log Triage `pin_lru` and `pin_lru_hybrid` were stopped for budget, so there is no Log Triage
  result for hybrid.
- **Infrastructure.** Embedding 2 allows only one text per request (a multi-part request returns a single aggregated
  embedding), and the project's per-minute embedding token quota throttled the semantic runs.

## How to run

```sh
cd bench
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
export GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json   # Vertex AI User role; never commit it
# LongMemEval data: longmemeval_s_cleaned.json from huggingface.co/datasets/xiaowu0162/longmemeval-cleaned
.venv/bin/python -m rcm_bench.run_cb --run main --cells "kv_store:R1000 kv_store:R2000 log_triage:L1600" --seeds 42
.venv/bin/python -m rcm_bench.run_lme --run lme --per-type 4        # path: rcm_bench/run_lme.py DATA
.venv/bin/python -m rcm_bench.report                                # writes results/results.md and .csv
```

The environment variables are `RCM_MODEL` (default `gemini-3.5-flash-lite`), `RCM_CAP_USD` (hard stop, default 14)
and `RCM_EMBED_CONCURRENCY` (default 4). Raw runs, snapshots, the ledger and the embedding cache go to `runs/`, which is
git-ignored. So are `*.json` files under `bench/`, so no key can be committed.

## Licences and attribution

The ContextBench runner and graders are Apache-2.0 and used as an installed dependency. GrepMem's summary prompt,
resume template and harness note (MIT, © 2026 GrepMem contributors) are reused verbatim in `rcm_bench/agent.py`. The
LongMemEval judge prompts (MIT, © 2024 Di Wu) are reused in `rcm_bench/run_lme.py`. The rest of the code here is our
own and MIT.
