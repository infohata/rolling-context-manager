"""Vertex AI client wrapper: every model and embedding call is logged with tokens,
latency and cost, and checked against a hard spend cap before it is sent.

Prices are Vertex AI list prices (global endpoint, <=200K prompt), read from
https://cloud.google.com/vertex-ai/generative-ai/pricing on 9 Dec 2026.
"""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

from google import genai
from google.genai import types as T

PROJECT = os.environ.get("RCM_PROJECT", "teisutis")
MODEL = os.environ.get("RCM_MODEL", "gemini-3.5-flash-lite")
FALLBACK_MODEL = "gemini-3.1-flash-lite"
EMBED_MODEL = os.environ.get("RCM_EMBED_MODEL", "gemini-embedding-2-preview")
EMBED_LOCATION = os.environ.get("RCM_EMBED_LOCATION", "us-central1")  # not served on "global"
EMBED_DIM = 768
EMBED_CONCURRENCY = int(os.environ.get("RCM_EMBED_CONCURRENCY", "4"))  # per-minute token quota on the project

# USD per 1M tokens: (input, cached input, output incl. thinking)
PRICES = {
    "gemini-3.5-flash-lite": (0.30, 0.03, 2.50),
    "gemini-3.1-flash-lite": (0.25, 0.025, 1.50),
}
EMBED_PRICE = 0.20  # gemini-embedding-2-preview, text input, online

CAP_USD = float(os.environ.get("RCM_CAP_USD", "14.0"))  # hard stop below the $15 brief cap
LEDGER = Path(os.environ.get("RCM_LEDGER", Path(__file__).resolve().parents[1] / "runs" / "ledger.jsonl"))


class BudgetExceeded(RuntimeError):
    pass


_lock = threading.Lock()
_spent: float | None = None


def spent() -> float:
    global _spent
    with _lock:
        if _spent is None:
            _spent = 0.0
            if LEDGER.exists():
                for line in LEDGER.read_text().splitlines():
                    if line.strip():
                        _spent += json.loads(line).get("cost", 0.0)
        return _spent


def _record(rec: dict) -> None:
    global _spent
    spent()
    with _lock:
        LEDGER.parent.mkdir(parents=True, exist_ok=True)
        with LEDGER.open("a") as f:
            f.write(json.dumps(rec) + "\n")
        _spent += rec["cost"]


def guard(est_cost: float) -> None:
    if spent() + est_cost > CAP_USD:
        raise BudgetExceeded(f"spent ${spent():.3f} + est ${est_cost:.3f} > cap ${CAP_USD}")


def cost_of(model: str, prompt: int, cached: int, out: int) -> float:
    pin, pcache, pout = PRICES[model]
    return ((prompt - cached) * pin + cached * pcache + out * pout) / 1e6


_client = None
_eclient = None
_client_lock = threading.Lock()


def client():
    global _client
    with _client_lock:
        if _client is None:
            _client = genai.Client(vertexai=True, project=PROJECT, location="global",
                                   http_options=T.HttpOptions(timeout=180_000))
    return _client


def eclient():
    global _eclient
    with _client_lock:
        if _eclient is None:
            _eclient = genai.Client(vertexai=True, project=PROJECT, location=EMBED_LOCATION,
                                    http_options=T.HttpOptions(timeout=60_000))
    return _eclient


def generate(contents, *, system: str, tools=None, tag: dict, max_output: int = 4096,
             est_prompt_tokens: int = 0, tool_mode: str | None = None):
    """One generate_content call. Returns the response. Logs a ledger record."""
    guard(cost_of(MODEL, est_prompt_tokens, 0, 1500))
    cfg = T.GenerateContentConfig(
        system_instruction=system,
        max_output_tokens=max_output,
        tools=tools,
        thinking_config=T.ThinkingConfig(thinking_level="low"),
        automatic_function_calling=T.AutomaticFunctionCallingConfig(disable=True) if tools else None,
        tool_config=T.ToolConfig(function_calling_config=T.FunctionCallingConfig(mode=tool_mode)) if (tools and tool_mode) else None,
    )
    last = None
    for attempt in range(6):
        t0 = time.time()
        try:
            r = client().models.generate_content(model=MODEL, contents=contents, config=cfg)
            break
        except Exception as e:  # rate limits / transient errors
            last = e
            msg = str(e)
            if msg[:3] in ("400", "401", "403", "404"):
                raise
            time.sleep(min(60, 4 * 2 ** attempt))  # 429 / 5xx / timeouts
            continue
    else:
        raise last
    dt = time.time() - t0
    u = r.usage_metadata
    prompt = u.prompt_token_count or 0
    cached = u.cached_content_token_count or 0
    out = (u.candidates_token_count or 0) + (u.thoughts_token_count or 0)
    rec = {
        "ts": time.time(), "kind": "generate", "model": MODEL,
        "input_tokens": prompt, "cached_content_token_count": u.cached_content_token_count,
        "output_tokens": u.candidates_token_count or 0, "thoughts_tokens": u.thoughts_token_count or 0,
        "latency_s": round(dt, 3), "cost": cost_of(MODEL, prompt, cached, out), **tag,
    }
    _record(rec)
    return r, rec


def _embed_one(text: str, task: str, tag: dict) -> list[float]:
    est = len(text) / 4
    guard(est * EMBED_PRICE / 1e6)
    cfg = T.EmbedContentConfig(output_dimensionality=EMBED_DIM, task_type=task)
    last = None
    for attempt in range(20):
        t0 = time.time()
        try:
            r = eclient().models.embed_content(model=EMBED_MODEL, contents=text, config=cfg)
            break
        except Exception as e:
            last = e
            if str(e)[:3] in ("400", "401", "403", "404"):
                raise
            time.sleep(min(60, 2 * 2 ** attempt))  # 429 quota / 5xx / timeouts
            continue
    else:
        raise last
    _record({"ts": time.time(), "kind": "embed", "model": EMBED_MODEL, "n": 1,
             "input_tokens_est": int(est), "latency_s": round(time.time() - t0, 3),
             "cost": est * EMBED_PRICE / 1e6, **tag})
    return list(r.embeddings[0].values)


def embed(texts: list[str], *, task: str, tag: dict) -> list[list[float]]:
    """Embed texts, one request per text: gemini-embedding-2-preview is multimodal and
    aggregates a multi-part request into ONE embedding, so batching is not possible.
    It returns no token count, so cost is estimated from characters (4 chars/token)."""
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(EMBED_CONCURRENCY) as ex:
        return list(ex.map(lambda t: _embed_one(t, task, tag), texts))
