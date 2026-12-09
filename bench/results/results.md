### ContextBench (official generators, graders and 32K o200k budget; seed 42; 24 queries per instance)

| Task | Variant | Accuracy | Lookup / count | Model calls | Avg input tok/call | Cached share | Cost (USD) |
|---|---|---:|---:|---:|---:|---:|---:|
| kv_store R1000 | full_trunc | 0.00 |  | 22 | 18,628 | 73% | 0.043 |
| kv_store R1000 | summary_grep | 1.00 |  | 35 | 22,751 | 77% | 0.077 |
| kv_store R1000 | pin_lru | 0.25 |  | 32 | 19,787 | 51% | 0.108 |
| kv_store R1000 | pin_lru_grep | 1.00 |  | 41 | 20,253 | 87% | 0.058 |
| kv_store R1000 | pin_lru_sem | 0.58 |  | 96 | 23,034 | 76% | 0.216 |
| kv_store R1000 | pin_lru_hybrid | 0.92 |  | 45 | 20,647 | 62% | 0.127 |
| kv_store R2000 | full_trunc | 0.00 |  | 32 | 19,445 | 63% | 0.082 |
| kv_store R2000 | summary_grep | 0.92 |  | 44 | 21,063 | 77% | 0.088 |
| kv_store R2000 | pin_lru | 0.25 |  | 39 | 21,550 | 57% | 0.126 |
| kv_store R2000 | pin_lru_grep | 0.92 |  | 56 | 17,959 | 60% | 0.143 |
| kv_store R2000 | pin_lru_sem | 0.42 |  | 104 | 22,144 | 59% | 0.335 |
| kv_store R2000 | pin_lru_hybrid | 1.00 |  | 77 | 19,727 | 46% | 0.275 |
| log_triage L1600 | full_trunc | 0.00 | 0.00 / 0.00 | 128 | 27,147 | 90% | 0.211 |
| log_triage L1600 | summary_grep | 1.00 | 1.00 / 1.00 | 143 | 19,434 | 86% | 0.201 |
| log_triage L1600 | pin_lru_grep | 1.00 | 1.00 / 1.00 | 151 | 25,720 | 85% | 0.282 |
| log_triage L1600 | pin_lru_sem | 0.25 | 0.50 / 0.00 | 411 | 26,896 | 39% | 2.194 |
| log_triage L1600 | pin_lru_hybrid | not completed (stopped, see README) | | | | | |

### LongMemEval_S subset (16 questions: 4 each of single-session-user, single-session-assistant, knowledge-update, multi-session)

| Variant | Accuracy | SSU | SSA | KU | MS | Avg calls at question | Avg input tok at question | Question cost / q | Ingest (summary) cost / q | Total / q |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| full_trunc | 0.19 (3/16) | 0.00 | 0.50 | 0.25 | 0.00 | 1.0 | 26,384 | 0.0093 | 0.0000 | 0.0093 |
| summary_grep | 0.69 (11/16) | 0.75 | 0.50 | 1.00 | 0.50 | 2.4 | 55,329 | 0.0097 | 0.0445 | 0.0542 |
| pin_lru | 0.31 (5/16) | 0.25 | 0.75 | 0.25 | 0.00 | 1.0 | 26,810 | 0.0092 | 0.0000 | 0.0092 |
| pin_lru_grep | 0.62 (10/16) | 0.75 | 1.00 | 0.50 | 0.25 | 2.5 | 66,547 | 0.0129 | 0.0000 | 0.0129 |
| pin_lru_sem | 0.69 (11/16) | 1.00 | 1.00 | 0.50 | 0.25 | 2.4 | 62,060 | 0.0111 | 0.0000 | 0.0111 |
| pin_lru_hybrid | 0.88 (14/16) | 1.00 | 1.00 | 0.75 | 0.75 | 2.0 | 52,238 | 0.0108 | 0.0000 | 0.0108 |

Embedding spend (gemini-embedding-2-preview, estimated from characters; one disk cache is shared by the semantic and hybrid variants, so it is listed per task, not per variant): kv_store R1000 $0.010, kv_store R2000 $0.011, log_triage L1600 $0.011, longmemeval $0.646.

**Spend (ledger, all calls incl. pilots and judge):** $12.87 total = $12.19 generation (2731 calls, 65,628,498 input tokens, 31,503,737 cached) + $0.68 embeddings (28311 requests, est.). Models: ['gemini-3.5-flash-lite', 'gemini-embedding-2-preview'].
