"""Records every tools/call on an MCP server and sends it to the collector.

Works with the official `mcp` package, both major versions:
- mcp 2.x: `MCPServer` and the low-level `Server` (handlers in `_request_handlers`, keyed by method).
- mcp 1.x: `FastMCP` and the low-level `Server` (handlers in `request_handlers`, keyed by request type).
"""

from __future__ import annotations

import dataclasses
import inspect
import json
import re
import time
import uuid
import weakref
from contextvars import ContextVar
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from typing import Any

import anyio.to_thread

from .redact import _compile, mask_values, redact, redact_string, secret_values
from .transport import SenderLease, lease_sender

_MARK = "_agenttrail_wrapped"
_STATELESS_SINCE = "2026-07-28"  # MCP protocol version that dropped the initialize handshake
MAX_ERROR = 500
MAX_ARGS_BYTES = 32_000  # the collector rejects larger args


class Trail:
    """Handle returned by `instrument()`. Servers that report to the same collector with the same key share one
    sender, so flush() sends their events too and `dropped` counts for all of them."""

    def __init__(self, lease: SenderLease) -> None:
        self._lease = lease
        self._sender = lease.sender

    @property
    def dropped(self) -> int:
        return self._sender.dropped

    async def flush(self) -> None:
        await anyio.to_thread.run_sync(self._sender.flush, abandon_on_cancel=True)

    async def close(self, timeout: float = 5.0) -> None:
        """Flushes. The last Trail on a shared sender also stops it: it sends for at most `timeout` seconds,
        and whatever is still queued then counts as dropped."""
        await anyio.to_thread.run_sync(self._lease.release, timeout, abandon_on_cancel=True)

    def flush_sync(self) -> None:
        self._sender.flush()

    def close_sync(self, timeout: float = 5.0) -> None:
        self._lease.release(timeout)


class _WrappingDict(dict):
    """A handler dict that wraps the tools/call handler whenever one is set, so tools added later are covered."""

    def __init__(self, data: dict, key: Any, wrap: Callable[[Any], Any]) -> None:
        super().__init__()
        self._key = key
        self._wrap = wrap
        self.update(data)

    def __setitem__(self, k: Any, v: Any) -> None:
        super().__setitem__(k, self._wrap(v) if k == self._key else v)

    def update(self, *args: Any, **kwargs: Any) -> None:
        for k, v in dict(*args, **kwargs).items():
            self[k] = v

    def setdefault(self, k: Any, default: Any = None) -> Any:
        if k not in self:
            self[k] = default
        return self[k]


def _lowlevel(server: Any) -> tuple[Any, int]:
    # MCPServer (2.x) keeps the low-level server in _lowlevel_server, FastMCP (1.x) in _mcp_server
    for attr in ("_lowlevel_server", "_mcp_server"):
        inner = getattr(server, attr, None)
        if inner is not None:
            server = inner
            break
    if isinstance(getattr(server, "_request_handlers", None), dict) and hasattr(server, "get_request_handler"):
        return server, 2
    if isinstance(getattr(server, "request_handlers", None), dict):
        return server, 1
    raise TypeError("agenttrail: pass an MCPServer, FastMCP or Server from the `mcp` package")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _get(obj: Any, *names: str) -> Any:
    for n in names:
        v = obj.get(n) if isinstance(obj, dict) else getattr(obj, n, None)
        if v is not None:
            return v
    return None


def _first_text(result: Any) -> str | None:
    for item in _get(result, "content") or []:
        if _get(item, "type") == "text" and _get(item, "text"):
            return str(_get(item, "text"))
    return None


def _outcome(result: Any) -> tuple[str, str | None]:
    result = getattr(result, "root", result)  # 1.x wraps results in ServerResult
    if _get(result, "is_error", "isError"):
        return "error", _first_text(result)
    if _get(result, "code") is not None and _get(result, "message") is not None and _get(result, "content") is None:
        return "error", str(_get(result, "message"))  # ErrorData returned by a low-level handler
    return "ok", None


def _fit(args: Any) -> Any:
    size = len(json.dumps(args, default=str))
    return args if size <= MAX_ARGS_BYTES else {"[truncated]": f"{size} bytes of arguments"}


def _header(ctx: Any, name: str) -> str | None:
    headers = getattr(getattr(ctx, "request", None), "headers", None)
    try:
        return headers.get(name) if headers is not None else None
    except Exception:
        return None


def instrument(
    server: Any,
    api_key: str,
    endpoint: str = "http://localhost:8787",
    identify: Callable[[Any], Any] | None = None,
    redact_keys: Iterable[str | re.Pattern[str]] | None = None,
    disable_redaction: bool = False,
    flush_interval: float = 2.0,
    max_batch: int = 50,
    max_queue: int = 10_000,
    on_error: Callable[[BaseException], None] | None = None,
) -> Trail:
    """Records every tools/call on this MCP server and sends it to the collector.

    `identify(ctx)` gets the request context and may return the end user behind the session (sync or async).
    `redact_keys` are extra argument names to mask, on top of passwords, tokens, keys, PINs and card codes.
    `disable_redaction` is for local testing only.
    """
    low, major = _lowlevel(server)
    lease = lease_sender(endpoint, api_key, flush_interval=flush_interval, max_batch=max_batch, max_queue=max_queue,
                         on_error=on_error)
    sender = lease.sender
    extra_keys = _compile(redact_keys)

    def clean(error: str | None, secrets: list[str]) -> str | None:
        if error and not disable_redaction:
            error = mask_values(redact_string(error), secrets)
        return error[:MAX_ERROR] if error else error  # cut after masking, so a cut value cannot slip past

    # stdio and in-memory connections carry no session id, so each connection gets its own
    conn_ids: weakref.WeakKeyDictionary[Any, str] = weakref.WeakKeyDictionary()
    fallback_ids: dict[int, str] = {}

    process_id = f"conn-{uuid.uuid4()}"

    def session_of(ctx: Any) -> str | None:
        session = getattr(ctx, "session", None)
        conn = getattr(session, "_connection", None) or session
        sid = getattr(conn, "session_id", None) or _header(ctx, "mcp-session-id")
        if sid:
            return str(sid)
        if str(getattr(ctx, "protocol_version", "") or "") >= _STATELESS_SINCE:
            # Stateless protocol: every request gets a fresh Connection, so it cannot group calls. A stdio or
            # in-process server serves one client, so the process is the session. Over HTTP there is none.
            return None if getattr(ctx, "request", None) is not None else process_id
        try:
            cid = conn_ids.get(conn) if conn is not None else None
            if cid is None:
                cid = f"conn-{uuid.uuid4()}"
                if conn is not None:
                    conn_ids[conn] = cid
            return cid
        except TypeError:  # not weak-referenceable
            return fallback_ids.setdefault(id(conn), f"conn-{uuid.uuid4()}")

    def client_of(ctx: Any) -> tuple[str | None, str | None]:
        params = getattr(getattr(ctx, "session", None), "client_params", None)
        info = _get(params, "client_info", "clientInfo")
        return _get(info, "name"), _get(info, "version")

    async def user_of(ctx: Any) -> str | None:
        if identify is None:
            return None
        try:
            user = identify(ctx)
            if inspect.isawaitable(user):
                user = await user
            return None if user is None else str(user)
        except Exception:
            return None

    async def record(ctx: Any, params: Any, call: Callable[[], Any]) -> Any:
        started = time.perf_counter()
        try:
            base = await describe(ctx, params)
        except Exception:
            return await call()  # recording must never break the call

        secrets = [] if disable_redaction else secret_values(_get(params, "arguments"), extra_keys)

        def push(status: str, error: str | None) -> None:
            sender.push({**base, "status": status, "error": clean(error, secrets),
                         "duration_ms": round((time.perf_counter() - started) * 1000)})

        hidden: list[str] = []
        token = hidden_cause.set(hidden)
        try:
            result = await call()
        except BaseException as err:  # recorded, then re-raised unchanged (cancellation too)
            push("error", str(err) or type(err).__name__)
            raise
        finally:
            hidden_cause.reset(token)
        try:
            status, error = _outcome(result)
            push(status, (hidden[-1] if hidden and status == "error" else error))
        except Exception:
            pass
        return result

    async def describe(ctx: Any, params: Any) -> dict[str, Any]:
        args = _get(params, "arguments")
        client_name, client_version = client_of(ctx)
        return {
            "id": str(uuid.uuid4()),
            "ts": _now_iso(),
            "session_id": session_of(ctx),
            "user_id": await user_of(ctx),
            "client_name": client_name,
            "client_version": client_version,
            "server_name": getattr(low, "name", None),
            "server_version": getattr(low, "version", None),
            "tool": str(_get(params, "name") or "unknown"),
            "args": _fit(args if disable_redaction else redact(args, extra_keys)),
        }

    def mark(fn: Any) -> Any:
        setattr(fn, _MARK, True)
        return fn

    # MCPServer (2.x) shows the client only "Error executing tool <name>" for an unexpected exception.
    # The audit log keeps the real cause, redacted like every other error.
    hidden_cause: ContextVar[list[str] | None] = ContextVar("agenttrail_hidden_cause", default=None)
    original_call_tool = getattr(server, "call_tool", None) if server is not low and major == 2 else None
    if original_call_tool is not None and not getattr(original_call_tool, _MARK, False):
        async def call_tool(*args: Any, **kwargs: Any) -> Any:
            try:
                return await original_call_tool(*args, **kwargs)
            except Exception as err:
                holder = hidden_cause.get()
                if holder is not None and err.__cause__ is not None:
                    holder.append(f"{err}: {err.__cause__}")
                raise

        server.call_tool = mark(call_tool)

    if major == 2:
        def wrap(entry: Any) -> Any:
            handler = getattr(entry, "handler", None)
            if handler is None or getattr(handler, _MARK, False):
                return entry

            async def wrapped(ctx: Any, params: Any) -> Any:
                return await record(ctx, params, lambda: handler(ctx, params))

            return dataclasses.replace(entry, handler=mark(wrapped))

        low._request_handlers = _WrappingDict(low._request_handlers, "tools/call", wrap)
    else:
        from mcp import types

        def wrap(handler: Any) -> Any:
            if getattr(handler, _MARK, False):
                return handler

            async def wrapped(req: Any) -> Any:
                try:
                    ctx = low.request_context
                except Exception:
                    ctx = None
                return await record(ctx, getattr(req, "params", None), lambda: handler(req))

            return mark(wrapped)

        low.request_handlers = _WrappingDict(low.request_handlers, types.CallToolRequest, wrap)
        experimental = getattr(low, "_experimental_handlers", None)
        if experimental is not None:  # created before instrument(): it registers into the dict it was given
            experimental._request_handlers = low.request_handlers

    return Trail(lease)
