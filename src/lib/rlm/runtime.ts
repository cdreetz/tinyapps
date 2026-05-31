export type RlmRuntimeMode = "demo" | "sheets";

export function buildExecutablePython({
  mode,
  sheet,
  scratchpad,
  code,
}: {
  mode: RlmRuntimeMode;
  sheet?: Record<string, string>;
  scratchpad?: string;
  code: string;
}): string {
  return `${buildRlmPythonRuntime({ mode, sheet, scratchpad })}\n\n# --- generated RLM program ---\ntry:\n${indentPython(code)}\nexcept Exception as exc:\n    import traceback as _traceback\n    _emit("error", {"name": type(exc).__name__, "message": str(exc), "traceback": _traceback.format_exc()})\n    raise\n\nif _FINAL_ANSWER is None:\n    final("Done.")\n`;
}

function indentPython(code: string): string {
  const normalized = code.trimEnd();
  if (!normalized.trim()) return "    pass";
  return normalized
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

function buildRlmPythonRuntime({
  mode,
  sheet,
  scratchpad,
}: {
  mode: RlmRuntimeMode;
  sheet?: Record<string, string>;
  scratchpad?: string;
}): string {
  const sheetJson = JSON.stringify(sheet ?? {});
  const scratchpadJson = JSON.stringify(scratchpad ?? "");
  const modeJson = JSON.stringify(mode);

  return String.raw`
# --- injected RLM runtime ---
import json
import os
import re
import time
import traceback
import urllib.error
import urllib.request
import uuid

_RLM_EVENT_PREFIX = "__RLM_EVENT__"
_RLM_MODE = ${modeJson}
_INITIAL_SHEET = json.loads(${JSON.stringify(sheetJson)})
_INITIAL_SCRATCHPAD = json.loads(${JSON.stringify(scratchpadJson)})
_RLM_MODEL = os.environ.get("RLM_MODEL", "gpt-5.4")
_MAX_RLM_DEPTH = int(os.environ.get("RLM_MAX_DEPTH", "3"))
_MAX_RLM_CALLS = int(os.environ.get("RLM_MAX_CALLS", "20"))
_MAX_LLM_CALLS = int(os.environ.get("RLM_MAX_LLM_CALLS", "40"))
_rlm_depth = 0
_rlm_calls = 0
_llm_calls = 0
_notes = []
_memory = {}
_call_stack = []
_FINAL_ANSWER = None


def _json_default(value):
    try:
        return str(value)
    except Exception:
        return "<unserializable>"


def _emit(event, data=None):
    payload = {"event": event, "data": data or {}, "t": time.time()}
    print(_RLM_EVENT_PREFIX + json.dumps(payload, default=_json_default), flush=True)


def _short(value, limit=1200):
    text = value if isinstance(value, str) else json.dumps(value, default=_json_default)
    if len(text) > limit:
        return text[:limit] + "...";
    return text


def note(text):
    text = str(text)
    _notes.append(text)
    _emit("note", {"text": text})
    return text


def remember(key, value):
    _memory[str(key)] = value
    _emit("memory_write", {"key": str(key), "value": _short(value)})
    return value


def recall(key, default=None):
    return _memory.get(str(key), default)


def context():
    return {
        "mode": _RLM_MODE,
        "notes": list(_notes),
        "memory": dict(_memory),
        "scratchpad": scratchpad.read() if "scratchpad" in globals() else "",
        "sheet": sheet.snapshot() if "sheet" in globals() else {},
    }


def _openai_chat(messages):
    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        raise RuntimeError("OPENAI_API_KEY is not available inside the sandbox.")

    body = json.dumps({
        "model": _RLM_MODEL,
        "messages": messages,
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://api.openai.com/v1/chat/completions",
        data=body,
        headers={
            "Authorization": "Bearer " + api_key,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            payload = json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")
        raise RuntimeError("OpenAI request failed: " + detail[:1200])
    return payload["choices"][0]["message"]["content"]


def _extract_code(text):
    match = re.search(r"\x60\x60\x60(?:python|py)?\s*([\s\S]*?)\x60\x60\x60", text, re.IGNORECASE)
    return (match.group(1) if match else text).strip()


def _nested_system_prompt():
    sheet_helpers = """
Sheet helpers are available:
- sheet.get("A1") -> raw string value
- sheet.set("A1", value) -> writes one cell and streams it to the UI
- sheet.set_many([("A1", "Header"), ("B1", "Value")])
- sheet.write_table("A1", rows) where rows is a list of row lists
- sheet.pending("A2", "short description") before expensive work for a cell
- sheet.note("A2", "trace text") for per-cell trace
- sheet.error("A2", "message") for a cell failure
Use only columns A-Z.
Scratchpad helpers are available:
- scratchpad.read()
- scratchpad.write(text)
- scratchpad.append(text)
- scratchpad.clear()
"""
    common = """
You are a Recursive Language Model running as a Python program generator.
Output ONLY Python code. Do not use Markdown fences.
The code runs in an existing Python REPL with shared helpers:
- rlm(prompt, cell=None): recursively generate and execute a Python program for a subtask
- llm(prompt, cell=None): ask a normal language model for text
- search(query, cell=None): ask Exa for a web answer
- note(text), remember(key, value), recall(key), context()
- return_value(value): return a value from this recursive call
- result = value also returns a value when the program ends
Prefer small, inspectable programs. Decompose with rlm() when a subtask is meaningfully independent.
For nested calls, do not call final(). Use return_value(...) or assign result.
"""
    if _RLM_MODE == "sheets":
        return common + sheet_helpers
    return common + "When the subtask is complete, call return_value(value) or assign result.\n"


def _generate_code(prompt, depth):
    messages = [
        {"role": "system", "content": _nested_system_prompt()},
        {
            "role": "user",
            "content": "Subtask:\n" + str(prompt) + "\n\nCurrent context JSON:\n" + json.dumps(context(), default=_json_default)[:8000],
        },
    ]
    raw = _openai_chat(messages)
    return _extract_code(raw)


def _run_generated_code(code, call_id):
    frame = {"id": call_id, "result": None}
    _call_stack.append(frame)
    try:
        globals().pop("result", None)
        exec(code, globals())
        if frame["result"] is None and "result" in globals():
            frame["result"] = globals()["result"]
        return frame["result"]
    finally:
        _call_stack.pop()


def return_value(value):
    if not _call_stack:
        final(value)
        return value
    _call_stack[-1]["result"] = value
    return value


answer = return_value


def llm(prompt, cell=None):
    global _llm_calls
    _llm_calls += 1
    if _llm_calls > _MAX_LLM_CALLS:
        raise RuntimeError("RLM LLM call budget exceeded.")

    call_id = "llm_" + uuid.uuid4().hex[:8]
    prompt = str(prompt)
    _emit("llm_call", {"id": call_id, "prompt": prompt, "cell": cell})
    if cell:
        _emit_cell(cell, "subagent_event", {"kind": "tool_call", "tool": "llm", "input": {"prompt": prompt}})
    text = _openai_chat([
        {"role": "system", "content": "Return a direct, useful answer. Be concise unless the task requires detail."},
        {"role": "user", "content": prompt},
    ]).strip()
    _emit("llm_result", {"id": call_id, "value": _short(text), "cell": cell})
    if cell:
        _emit_cell(cell, "subagent_event", {"kind": "tool_result", "tool": "llm", "output": text})
    return text


def search(query, cell=None):
    global _llm_calls
    query = str(query)
    call_id = "search_" + uuid.uuid4().hex[:8]
    _emit("search_call", {"id": call_id, "query": query, "cell": cell})
    if cell:
        _emit_cell(cell, "subagent_event", {"kind": "tool_call", "tool": "exa_answer", "input": {"query": query}})

    api_key = os.environ.get("EXA_API_KEY")
    if not api_key:
        text = llm("Answer this as accurately as you can: " + query, cell=cell)
        _emit("search_result", {"id": call_id, "value": _short(text), "cell": cell})
        return text

    body = json.dumps({"query": query}).encode("utf-8")
    req = urllib.request.Request(
        "https://api.exa.ai/answer",
        data=body,
        headers={"x-api-key": api_key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as res:
            payload = json.loads(res.read().decode("utf-8"))
        answer_text = payload.get("answer")
        if not isinstance(answer_text, str):
            answer_text = json.dumps(answer_text, default=_json_default)
        citations = payload.get("citations") or []
        result = answer_text.strip()
        _emit("search_result", {"id": call_id, "value": _short(result), "citations": citations[:3], "cell": cell})
        if cell:
            _emit_cell(cell, "subagent_event", {"kind": "tool_result", "tool": "exa_answer", "output": {"answer": result, "citations": citations[:3]}})
        return result
    except Exception as exc:
        _emit("search_error", {"id": call_id, "message": str(exc), "cell": cell})
        if cell:
            _emit_cell(cell, "subagent_event", {"kind": "error", "message": str(exc)})
        raise


def rlm(prompt, cell=None):
    global _rlm_depth, _rlm_calls
    prompt = str(prompt)
    if _rlm_depth >= _MAX_RLM_DEPTH:
        return llm(prompt, cell=cell)
    _rlm_calls += 1
    if _rlm_calls > _MAX_RLM_CALLS:
        raise RuntimeError("RLM recursive call budget exceeded.")

    call_id = "rlm_" + uuid.uuid4().hex[:8]
    next_depth = _rlm_depth + 1
    _emit("rlm_call", {"id": call_id, "depth": next_depth, "prompt": prompt, "cell": cell})
    if cell:
        _emit_cell(cell, "subagent_event", {"kind": "start", "query": prompt})
        _emit_cell(cell, "subagent_event", {"kind": "tool_call", "tool": "rlm", "input": {"prompt": prompt, "depth": next_depth}})

    code = _generate_code(prompt, next_depth)
    _emit("rlm_code", {"id": call_id, "depth": next_depth, "code": code, "cell": cell})
    if cell:
        _emit_cell(cell, "subagent_event", {"kind": "tool_result", "tool": "rlm_generate", "output": {"code": code}})

    _rlm_depth = next_depth
    try:
        value = _run_generated_code(code, call_id)
    except Exception as exc:
        _emit("rlm_error", {"id": call_id, "depth": next_depth, "message": str(exc), "traceback": traceback.format_exc(), "cell": cell})
        if cell:
            _emit_cell(cell, "subagent_event", {"kind": "error", "message": str(exc)})
        raise
    finally:
        _rlm_depth -= 1

    _emit("rlm_result", {"id": call_id, "depth": next_depth, "value": _short(value), "cell": cell})
    if cell:
        _emit_cell(cell, "subagent_event", {"kind": "done", "value": "" if value is None else str(value)})
    return value


def _col_to_index(col):
    n = 0
    for ch in col.upper():
        n = n * 26 + ord(ch) - 64
    return n - 1


def _index_to_col(index):
    index += 1
    out = ""
    while index:
        index, rem = divmod(index - 1, 26)
        out = chr(65 + rem) + out
    return out


def _addr_parts(addr):
    match = re.match(r"^([A-Za-z]+)(\d+)$", str(addr).strip())
    if not match:
        raise ValueError("Invalid cell address: " + str(addr))
    col = match.group(1).upper()
    row = int(match.group(2))
    return row, col


def _emit_cell(addr, event, data):
    row, col = _addr_parts(addr)
    payload = dict(data)
    payload["row"] = row
    payload["col"] = col
    _emit(event, payload)


def _cell_value(value):
    if value is None:
        return ""
    if isinstance(value, (dict, list, tuple)):
        return json.dumps(value, default=_json_default)
    return str(value)


class SheetRuntime:
    def __init__(self, initial):
        self.values = {str(k).upper(): _cell_value(v) for k, v in dict(initial).items()}

    def snapshot(self):
        return dict(self.values)

    def get(self, addr, default=""):
        return self.values.get(str(addr).upper(), default)

    def set(self, addr, value):
        value = _cell_value(value)
        addr = str(addr).upper()
        self.values[addr] = value
        row, col = _addr_parts(addr)
        _emit("cell_result", {"row": row, "col": col, "value": value})
        _emit("subagent_event", {"row": row, "col": col, "kind": "done", "value": value})
        return value

    def set_many(self, cells):
        written = []
        if isinstance(cells, dict):
            iterator = cells.items()
        else:
            iterator = cells
        for addr, value in iterator:
            self.set(addr, value)
            written.append(str(addr).upper())
        return written

    def write_table(self, start_addr, rows):
        start_row, start_col = _addr_parts(start_addr)
        start_idx = _col_to_index(start_col)
        written = []
        for r_offset, row_values in enumerate(rows):
            for c_offset, value in enumerate(row_values):
                addr = _index_to_col(start_idx + c_offset) + str(start_row + r_offset)
                self.set(addr, value)
                written.append(addr)
        return written

    def pending(self, addr, query=""):
        row, col = _addr_parts(addr)
        query = str(query)
        _emit("cell_pending", {"row": row, "col": col, "query": query})
        _emit("subagent_event", {"row": row, "col": col, "kind": "start", "query": query})
        return addr

    def note(self, addr, text):
        row, col = _addr_parts(addr)
        _emit("subagent_event", {"row": row, "col": col, "kind": "text_delta", "text": str(text)})
        return text

    def error(self, addr, message):
        row, col = _addr_parts(addr)
        message = str(message)
        _emit("cell_error", {"row": row, "col": col, "message": message})
        _emit("subagent_event", {"row": row, "col": col, "kind": "error", "message": message})
        return message

    def range(self, start_addr, end_addr):
        start_row, start_col = _addr_parts(start_addr)
        end_row, end_col = _addr_parts(end_addr)
        start_c = _col_to_index(start_col)
        end_c = _col_to_index(end_col)
        out = {}
        for row in range(min(start_row, end_row), max(start_row, end_row) + 1):
            for col_idx in range(min(start_c, end_c), max(start_c, end_c) + 1):
                addr = _index_to_col(col_idx) + str(row)
                out[addr] = self.get(addr)
        return out


class ScratchpadRuntime:
    def __init__(self, initial):
        self.content = str(initial or "")

    def read(self):
        return self.content

    def write(self, text):
        self.content = str(text)
        _emit("scratchpad_update", {"content": self.content})
        return self.content

    def append(self, text):
        text = str(text)
        sep = "\n\n" if self.content and text else ""
        self.content = self.content + sep + text
        _emit("scratchpad_update", {"content": self.content})
        return self.content

    def clear(self):
        self.content = ""
        _emit("scratchpad_update", {"content": self.content})
        return self.content


sheet = SheetRuntime(_INITIAL_SHEET)
scratchpad = ScratchpadRuntime(_INITIAL_SCRATCHPAD)


def final(value):
    global _FINAL_ANSWER
    _FINAL_ANSWER = "" if value is None else str(value)
    _emit("final", {"value": _FINAL_ANSWER})
    return _FINAL_ANSWER


_emit("sandbox_start", {"mode": _RLM_MODE, "model": _RLM_MODEL, "max_depth": _MAX_RLM_DEPTH})
# --- end injected RLM runtime ---
`;
}
