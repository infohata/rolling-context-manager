"""Recall tools over the lossless history log: grep, semantic search, hybrid.

The log holds every message that ever entered the working context (ops, replies,
tool calls), split into lines with a label of the item it came from. Earlier recall
outputs are NOT logged, mirroring GrepMem (avoids duplicate recalled records).

- grep_history: case-insensitive regex over log lines (our own implementation,
  same interface idea as GrepMem's: pattern, max_matches, context_lines, count).
- search_history: dense retrieval over line chunks with gemini-embedding-2-preview,
  exact cosine top-k in memory (numpy), no ANN index.
- hybrid_search: BM25 (rank_bm25) + dense, fused with reciprocal rank fusion (k=60).
"""

from __future__ import annotations

import hashlib
import re
import sqlite3
import threading
from pathlib import Path

import numpy as np

from . import llm

GREP_CHARS = 6000        # result payload budget (GrepMem default)
GREP_MAX_MATCHES = 30
LINE_CHARS = 300
CHUNK_LINES = 8          # semantic chunk: up to 8 lines ...
CHUNK_CHARS = 900        # ... or ~900 characters, whichever first
SEARCH_K = 8

CACHE = Path(__file__).resolve().parents[1] / "runs" / "emb_cache.sqlite"
_db_lock = threading.Lock()


def _db():
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(CACHE, check_same_thread=False)
    con.execute("create table if not exists e (h text primary key, v blob)")
    return con


_con = None


def cached_embed(texts: list[str], task: str, tag: dict) -> np.ndarray:
    """Embeddings with a content-hash disk cache shared across variants and runs."""
    global _con
    with _db_lock:
        if _con is None:
            _con = _db()
    keys = [hashlib.sha1(f"{llm.EMBED_MODEL}|{task}|{t}".encode()).hexdigest() for t in texts]
    found = {}
    with _db_lock:
        for i in range(0, len(keys), 500):
            part = keys[i:i + 500]
            q = "select h, v from e where h in (%s)" % ",".join("?" * len(part))
            for h, v in _con.execute(q, part):
                found[h] = np.frombuffer(v, dtype=np.float32)
    missing = [(k, t) for k, t in zip(keys, texts) if k not in found]
    if missing:
        vecs = llm.embed([t for _, t in missing], task=task, tag=tag)
        with _db_lock:
            for (k, _), v in zip(missing, vecs):
                a = np.asarray(v, dtype=np.float32)
                found[k] = a
                _con.execute("insert or replace into e values (?, ?)", (k, a.tobytes()))
            _con.commit()
    M = np.stack([found[k] for k in keys]) if keys else np.zeros((0, llm.EMBED_DIM), np.float32)
    n = np.linalg.norm(M, axis=1, keepdims=True)
    return M / np.maximum(n, 1e-9)


_TOK = re.compile(r"[a-z0-9]+")


def bm25_tokens(text: str) -> list[str]:
    return _TOK.findall(text.lower())


class HistoryLog:
    def __init__(self, tag: dict):
        self.lines: list[tuple[str, str]] = []  # (label, line)
        self.chunks: list[tuple[str, str]] = []  # (label, chunk text)
        self.tag = tag
        self._emb: np.ndarray | None = None
        self._bm25 = None
        self._bm25_n = 0

    def add(self, label: str, text: str) -> None:
        lines = text.splitlines() or [""]
        self.lines.extend((label, ln) for ln in lines)
        buf: list[str] = []
        size = 0
        for ln in lines:
            if buf and (len(buf) >= CHUNK_LINES or size + len(ln) > CHUNK_CHARS):
                self.chunks.append((label, "\n".join(buf)))
                buf, size = [], 0
            buf.append(ln[:CHUNK_CHARS])
            size += len(ln)
        if buf and any(b.strip() for b in buf):
            self.chunks.append((label, "\n".join(buf)))

    # ------------------------------------------------------------------ grep
    def grep(self, pattern: str, max_matches: int = GREP_MAX_MATCHES, context_lines: int = 0,
             count: bool = False) -> tuple[str, set[str]]:
        try:
            rx = re.compile(pattern, re.IGNORECASE)
        except re.error as e:
            return f"invalid regex: {e}", set()
        hits = [i for i, (_, ln) in enumerate(self.lines) if rx.search(ln)]
        if count:
            return f"{len(hits)} matching lines", set()
        max_matches = max(1, min(int(max_matches or GREP_MAX_MATCHES), 100))
        out, labels, used = [], set(), 0
        shown = 0
        for i in hits:
            if shown >= max_matches:
                break
            lo, hi = max(0, i - context_lines), min(len(self.lines), i + context_lines + 1)
            block = "\n".join(f"[{self.lines[j][0]}] {self.lines[j][1][:LINE_CHARS]}" for j in range(lo, hi))
            if used + len(block) > GREP_CHARS:
                break
            out.append(block)
            labels.add(self.lines[i][0])
            used += len(block) + 1
            shown += 1
        head = f"{len(hits)} matching lines; showing {shown}."
        return head + ("\n" + "\n".join(out) if out else ""), labels

    # ------------------------------------------------------------- semantic
    def _ensure_emb(self) -> np.ndarray:
        n_have = 0 if self._emb is None else len(self._emb)
        if n_have < len(self.chunks):
            new = cached_embed([c for _, c in self.chunks[n_have:]], "RETRIEVAL_DOCUMENT", self.tag)
            self._emb = new if self._emb is None else np.vstack([self._emb, new])
        return self._emb

    def _dense_rank(self, query: str) -> list[int]:
        E = self._ensure_emb()
        if not len(E):
            return []
        q = cached_embed([query], "RETRIEVAL_QUERY", self.tag)[0]
        return list(np.argsort(-(E @ q)))

    def _bm25_rank(self, query: str) -> list[int]:
        from rank_bm25 import BM25Okapi
        if self._bm25 is None or self._bm25_n != len(self.chunks):
            self._bm25 = BM25Okapi([bm25_tokens(c) or ["_"] for _, c in self.chunks])
            self._bm25_n = len(self.chunks)
        s = self._bm25.get_scores(bm25_tokens(query) or ["_"])
        return [i for i in np.argsort(-s) if s[i] > 0]

    def _format(self, idx: list[int], k: int) -> tuple[str, set[str]]:
        out, labels, used = [], set(), 0
        for i in idx[:k]:
            label, text = self.chunks[i]
            block = f"--- [{label}]\n{text}"
            if used + len(block) > GREP_CHARS:
                break
            out.append(block)
            labels.add(label)
            used += len(block)
        return (f"top {len(out)} results:\n" + "\n".join(out)) if out else "no results", labels

    def search(self, query: str, k: int = SEARCH_K) -> tuple[str, set[str]]:
        k = max(1, min(int(k or SEARCH_K), 20))
        return self._format(self._dense_rank(query), k)

    def hybrid(self, query: str, k: int = SEARCH_K) -> tuple[str, set[str]]:
        k = max(1, min(int(k or SEARCH_K), 20))
        dense = self._dense_rank(query)[:200]
        sparse = self._bm25_rank(query)[:200]
        score: dict[int, float] = {}
        for r, i in enumerate(dense):
            score[i] = score.get(i, 0) + 1 / (60 + r)
        for r, i in enumerate(sparse):
            score[i] = score.get(i, 0) + 1 / (60 + r)
        return self._format(sorted(score, key=lambda i: -score[i]), k)
