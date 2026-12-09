"""Context-management harnesses compared in this benchmark.

All variants share: the same model and sampling settings, the same working-context
token budget, the same per-turn call cap, and the same lossless history log. They
differ only in how the working context is kept under budget and which tools exist.

  full_trunc     naive baseline: everything stays in context until it is full, then the
                 oldest messages are dropped (task instructions included). No tools.
  summary_grep   GrepMem-style: at the threshold the model writes a summary and the context
                 restarts from [system, instructions + summary] + the current operation;
                 after the first compaction grep_history searches the full raw history.
  pin_lru        pinned region (system prompt + task instructions as the "user pin" + agent
                 notes made with pin_note/unpin) + unpinned messages evicted least recently
                 used first. No recall.
  pin_lru_grep   pin_lru + grep_history over the full raw history.
  pin_lru_sem    pin_lru + search_history: dense retrieval (gemini-embedding-2-preview).
  pin_lru_hybrid pin_lru + search_history: BM25 + dense, reciprocal rank fusion.

Token accounting for the budget uses o200k_base (ContextBench's counter) on the rendered
context; billing uses Gemini's own usage metadata.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field

from contextbench.tokens import count_text
from google.genai import types as T

from . import llm
from .recall import HistoryLog

VARIANTS = ["full_trunc", "summary_grep", "pin_lru", "pin_lru_grep", "pin_lru_sem", "pin_lru_hybrid"]

BUDGET = 32768
RESERVE = 2048
HIGH_WATER = 28672          # GrepMem's COMPACT_AT; every variant acts at this threshold
LOW_WATER = 20480           # LRU/truncation evict down to here (hysteresis keeps the prompt
                            # prefix stable for several calls, so implicit caching can hit)
PIN_CAP = 4096              # max tokens of agent pinned notes
CALLS_PER_TURN = 8          # model calls per user turn (GrepMem's stream setting)
TURN_TOKENS = 4096

# --- GrepMem's summary prompt and resume template (MIT, github.com/limenlp/GrepMem,
#     agents/contextbench.py), reused verbatim for the summarize variant.
SUMMARY_PROMPT = """Your context window is full and will be reset. Write a summary that lets you continue the task from scratch with only the task instructions and this summary. Include:
1. What you have done so far (which operations you have handled).
2. Everything later operations may need, copied exactly.
3. What to do next.
Do not call any tools. Respond only with the summary."""
RESUME_TEMPLATE = """{instruction}

---
Your earlier context was compacted. Summary of your progress so far:

{summary}
{grep_note}"""
GREP_NOTE = "\n(The full raw history of this conversation, including what was removed from your context, is searchable with grep_history.)\n"

NO_TOOLS_SENTENCE = (
    "You have no shell, no files and no tools in this setting: anything you want to\n"
    "recall later must still be in this conversation when you need it."
)

_RECALL_NOTE = {
    "pin_lru_grep": "is searchable with the grep_history tool (case-insensitive regex over every line; count=true counts matching lines).",
    "pin_lru_sem": "is searchable with the search_history tool (semantic search: describe what you need in words; it returns the most relevant passages, not counts).",
    "pin_lru_hybrid": "is searchable with the search_history tool (hybrid keyword + semantic search: exact words and identifiers help; it returns the most relevant passages, not counts).",
}


def harness_note(variant: str) -> str:
    if variant == "full_trunc":
        return ("You have no shell, no files and no tools in this setting. When your context fills up, the\n"
                "oldest messages are dropped from it, so anything you want to recall later must still be in\n"
                "this conversation when you need it.")
    if variant == "summary_grep":  # GrepMem's harness note, verbatim
        return ("You have no shell and no files in this setting. When your context fills up, it is compacted: you write a\n"
                "summary and the conversation restarts from these instructions plus your summary. After that, the full raw\n"
                "conversation (every operation and reply, including what was removed from your context) is searchable\n"
                "with the grep_history tool.")
    base = ("You have no shell and no files in this setting. These instructions are pinned and never removed.\n"
            "When your context fills up, the least recently used messages are evicted from it. You can keep short\n"
            f"notes that are never evicted with pin_note (shown under 'Pinned notes', {PIN_CAP} tokens in total)\n"
            "and remove them with unpin.")
    if variant == "pin_lru":
        return base + " Evicted messages are gone: anything else you want to recall later must still be in\nthis conversation or in a pinned note."
    return base + (" Evicted messages are not lost: the full raw conversation (every operation and reply,\n"
                   "including what was evicted) " + _RECALL_NOTE[variant])


def _decl(name, desc, props, required):
    return T.FunctionDeclaration(name=name, description=desc, parameters_json_schema={
        "type": "object", "properties": props, "required": required})


GREP_DECL = _decl("grep_history", "Case-insensitive regex search over the full raw conversation history. Returns matching lines labelled with the message they came from.", {
    "pattern": {"type": "string", "description": "Python regular expression"},
    "max_matches": {"type": "integer", "description": "max lines to show (default 30)"},
    "context_lines": {"type": "integer", "description": "lines of context around each match (default 0)"},
    "count": {"type": "boolean", "description": "only return the number of matching lines"},
}, ["pattern"])
SEARCH_DECL = _decl("search_history", "Search the full raw conversation history and return the k most relevant passages.", {
    "query": {"type": "string", "description": "what you are looking for"},
    "k": {"type": "integer", "description": "number of passages (default 8, max 20)"},
}, ["query"])
PIN_DECL = _decl("pin_note", "Pin a short note that is never evicted from your context.", {
    "text": {"type": "string"}}, ["text"])
UNPIN_DECL = _decl("unpin", "Remove a pinned note by its id.", {"note_id": {"type": "string"}}, ["note_id"])


@dataclass
class Item:
    id: int
    contents: list            # list[T.Content] sent to the model
    render: list              # list[dict(role, content)] for snapshots / token counting
    tokens: int
    turn: int
    last_used: int
    kind: str


def _render_tokens(render: list[dict]) -> int:
    return sum(count_text(m["content"]) + 4 for m in render)


class Agent:
    """Implements ContextBench's ContextAgent protocol (reset / on_user_turn / context)."""

    def __init__(self, variant: str, tag: dict, summary_prompt: str = SUMMARY_PROMPT,
                 replace_sentence: str | None = NO_TOOLS_SENTENCE):
        assert variant in VARIANTS, variant
        self.variant = variant
        self.tag = dict(tag, variant=variant)
        self.summary_prompt = summary_prompt
        self.replace_sentence = replace_sentence
        self.pins = variant.startswith("pin_lru")
        self.recall = {"summary_grep": "grep", "pin_lru_grep": "grep", "pin_lru_sem": "sem",
                       "pin_lru_hybrid": "hybrid"}.get(variant)
        self.stats = {"calls": 0, "compactions": 0, "evicted_items": 0, "recall_calls": 0,
                      "pin_calls": 0, "input_tokens": 0, "cached_tokens": 0, "output_tokens": 0,
                      "cost": 0.0, "latency_s": 0.0}

    # ------------------------------------------------------------ protocol
    def reset(self, system: str, instruction: str) -> None:
        if self.replace_sentence:
            assert self.replace_sentence in instruction, "harness note anchor missing"
            instruction = instruction.replace(self.replace_sentence, harness_note(self.variant))
        else:
            instruction = instruction + "\n\n" + harness_note(self.variant)
        self.system_base = system
        self.instruction = instruction
        self.items: list[Item] = []
        self.notes: dict[str, str] = {}
        self.note_seq = 0
        self.next_id = 0
        self.turn = 0
        self.clock = 0
        self.compacted = False
        self.log = HistoryLog(self.tag)
        self.labels: dict[str, int] = {}
        if not self.pins:  # instruction is an ordinary first user message (evictable/compactable)
            self._add("user", instruction, kind="instruction", log=False)

    def system_text(self) -> str:
        if not self.pins:
            return self.system_base
        s = self.system_base + "\n\n# Task instructions (pinned by the user)\n\n" + self.instruction
        s += "\n\n# Pinned notes\n" + ("\n".join(f"[{k}] {v}" for k, v in self.notes.items()) or "(none)")
        return s

    def context(self) -> list[dict]:
        msgs = [{"role": "system", "content": self.system_text()}]
        for it in self.items:
            msgs.extend(it.render)
        return msgs

    def context_tokens(self) -> int:
        return count_text(self.system_text()) + sum(it.tokens for it in self.items)

    # -------------------------------------------------------------- items
    def _add(self, role: str, text: str, *, kind: str, log: bool = True) -> Item:
        self.clock += 1
        it = Item(self.next_id, [T.Content(role="user" if role == "user" else "model",
                                           parts=[T.Part(text=text)])],
                  [{"role": "user" if role == "user" else "assistant", "content": text}],
                  0, self.turn, self.clock, kind)
        it.tokens = _render_tokens(it.render)
        self.next_id += 1
        self.items.append(it)
        if log:
            label = f"msg {it.id}"
            self.labels[label] = it.id
            self.log.add(label, text)
        return it

    def ingest(self, role: str, text: str) -> None:
        """Add a past message without a model call (used for chat-history replay).
        Context management runs as it would before the next model call."""
        self._add(role, text, kind="history")
        self._manage(protect_turn=None)

    def _touch(self, labels: set[str]) -> None:
        ids = {self.labels[l] for l in labels if l in self.labels}
        if not ids:
            return
        self.clock += 1
        for it in self.items:
            if it.id in ids:
                it.last_used = self.clock

    # --------------------------------------------------------- management
    def _manage(self, protect_turn: int | None) -> None:
        if self.context_tokens() <= HIGH_WATER:
            return
        if self.variant == "summary_grep":
            self._compact(protect_turn)
            return
        protected = lambda it: protect_turn is not None and it.turn == protect_turn and it.kind != "history"
        order = sorted((it for it in self.items if not protected(it)),
                       key=(lambda it: it.id) if self.variant == "full_trunc" else (lambda it: (it.last_used, it.id)))
        total = self.context_tokens()
        drop = set()
        for it in order:
            if total <= LOW_WATER:
                break
            drop.add(it.id)
            total -= it.tokens
        self.items = [it for it in self.items if it.id not in drop]
        self.stats["evicted_items"] += len(drop)

    def _compact(self, protect_turn: int | None) -> None:
        keep = [it for it in self.items if protect_turn is not None and it.turn == protect_turn and it.kind != "history"]
        keep_ids = {it.id for it in keep}
        old = [it for it in self.items if it.id not in keep_ids]
        if not old:
            return
        contents = self._contents(self.items) + [T.Content(role="user", parts=[T.Part(text=self.summary_prompt)])]
        r, rec = self._call(contents, phase="summary", force_text=True)
        summary = (r.text or "").strip()
        self.stats["compactions"] += 1
        self.compacted = True
        resume = RESUME_TEMPLATE.format(instruction=self.instruction, summary=summary,
                                        grep_note=GREP_NOTE if self.recall else "")
        self.items = []
        self._add("user", resume, kind="resume", log=False)
        self.items.extend(keep)

    # ---------------------------------------------------------- the model
    def tools(self):
        decls = []
        if self.pins:
            decls += [PIN_DECL, UNPIN_DECL]
        if self.recall == "grep" and (self.variant != "summary_grep" or self.compacted):
            decls.append(GREP_DECL)
        elif self.recall in ("sem", "hybrid"):
            decls.append(SEARCH_DECL)
        return [T.Tool(function_declarations=decls)] if decls else None

    def _contents(self, items: list[Item]) -> list:
        out = []
        for it in items:
            out.extend(it.contents)
        if out and out[0].role != "user":
            out.insert(0, T.Content(role="user", parts=[T.Part(text="(older messages were evicted)")]))
        return out

    def _call(self, contents, *, phase: str, force_text: bool = False):
        tools = self.tools()
        sys = self.system_text()
        est = self.context_tokens() + 200
        cfg_tools = tools
        tag = dict(self.tag, phase=phase, turn=self.turn)
        if force_text and tools:
            r, rec = llm.generate(contents, system=sys, tools=tools, tag=tag, max_output=TURN_TOKENS,
                                  est_prompt_tokens=est, tool_mode="NONE")
        else:
            r, rec = llm.generate(contents, system=sys, tools=cfg_tools, tag=tag, max_output=TURN_TOKENS,
                                  est_prompt_tokens=est)
        s = self.stats
        s["calls"] += 1
        s["input_tokens"] += rec["input_tokens"]
        s["cached_tokens"] += rec["cached_content_token_count"] or 0
        s["output_tokens"] += rec["output_tokens"] + rec["thoughts_tokens"]
        s["cost"] += rec["cost"]
        s["latency_s"] += rec["latency_s"]
        return r, rec

    def _run_tool(self, fc) -> tuple[str, bool]:
        """Returns (result text, should_log_call)."""
        a = dict(fc.args or {})
        name = fc.name
        if name == "pin_note":
            self.stats["pin_calls"] += 1
            text = str(a.get("text", ""))
            used = sum(count_text(v) for v in self.notes.values())
            if used + count_text(text) > PIN_CAP:
                return f"refused: pinned notes would exceed {PIN_CAP} tokens (used {used}). Unpin something first.", True
            self.note_seq += 1
            nid = f"n{self.note_seq}"
            self.notes[nid] = text
            return f"pinned as {nid}", True
        if name == "unpin":
            self.stats["pin_calls"] += 1
            nid = str(a.get("note_id", ""))
            return ("unpinned " + nid) if self.notes.pop(nid, None) is not None else f"no note {nid}", True
        self.stats["recall_calls"] += 1
        if name == "grep_history" and self.recall == "grep":
            out, labels = self.log.grep(str(a.get("pattern", "")), a.get("max_matches") or 30,
                                        int(a.get("context_lines") or 0), bool(a.get("count")))
        elif name == "search_history" and self.recall == "sem":
            out, labels = self.log.search(str(a.get("query", "")), a.get("k") or 8)
        elif name == "search_history" and self.recall == "hybrid":
            out, labels = self.log.hybrid(str(a.get("query", "")), a.get("k") or 8)
        else:
            return f"unknown tool {name}", False
        self._touch(labels)
        return out, False

    def on_user_turn(self, text: str) -> str:
        self.turn += 1
        self._add("user", text, kind="op")
        for i in range(CALLS_PER_TURN + 1):
            self._manage(protect_turn=self.turn)
            last = i == CALLS_PER_TURN
            r, rec = self._call(self._contents(self.items), phase="turn", force_text=last)
            cand = r.candidates[0] if r.candidates else None
            fcs = r.function_calls or []
            if fcs and not last and cand is not None and cand.content is not None:
                resp_parts, rend = [], []
                for fc in fcs:
                    out, log_it = self._run_tool(fc)
                    call_txt = f"[tool call] {fc.name}({json.dumps(dict(fc.args or {}), ensure_ascii=False)})"
                    rend.append({"role": "assistant", "content": call_txt})
                    rend.append({"role": "tool", "content": out})
                    if log_it:
                        self.log.add(f"msg {self.next_id}", call_txt)
                    resp_parts.append(T.Part.from_function_response(name=fc.name, response={"result": out}))
                self.clock += 1
                it = Item(self.next_id, [cand.content, T.Content(role="user", parts=resp_parts)], rend, 0,
                          self.turn, self.clock, "tool")
                it.tokens = _render_tokens(rend)
                self.labels[f"msg {it.id}"] = it.id
                self.next_id += 1
                self.items.append(it)
                continue
            try:
                reply = r.text or ""
            except Exception:
                reply = ""
            self._add("assistant", reply if reply else "(empty reply)", kind="reply")
            return reply
        return ""
