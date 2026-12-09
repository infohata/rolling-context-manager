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
| log_triage L1600 | pin_lru_hybrid | error | | | | | |

### LongMemEval_S subset (16 questions: 4 each of single-session-user, single-session-assistant, knowledge-update, multi-session)

| Variant | Accuracy | SSU | SSA | KU | MS | Avg calls at question | Avg input tok at question | Question cost / q | Ingest (summary) cost / q | Total / q |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| full_trunc | 0.19 (3/16) | 0.00 | 0.50 | 0.25 | 0.00 | 1.0 | 26,384 | 0.0093 | 0.0000 | 0.0093 |
| summary_grep | 0.64 (9/14) | 0.75 | 0.50 | 1.00 | 0.33 | 2.4 | 56,978 | 0.0099 | 0.0445 | 0.0543 |
| pin_lru | 0.33 (5/15) | 0.25 | 0.75 | 0.25 | 0.00 | 1.0 | 26,790 | 0.0092 | 0.0000 | 0.0092 |
| pin_lru_grep | 0.64 (9/14) | 0.75 | 1.00 | 0.67 | 0.00 | 2.4 | 63,794 | 0.0130 | 0.0000 | 0.0130 |
| pin_lru_sem | 0.60 (6/10) | 1.00 | 1.00 | 0.50 | 0.00 | 2.2 | 57,862 | 0.0109 | 0.0000 | 0.0109 |
| pin_lru_hybrid | 0.78 (7/9) | 1.00 | 1.00 | 0.50 | 0.67 | 2.0 | 51,443 | 0.0105 | 0.0000 | 0.0105 |

**Spend (ledger, all calls incl. pilots and judge):** $8.50 total = $8.00 generation (2109 calls, 48,090,792 input tokens, 25,979,419 cached) + $0.50 embeddings (21045 requests, est.). Models: ['gemini-3.5-flash-lite', 'gemini-embedding-2-preview'].
