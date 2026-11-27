"""Sends events in batches from a background thread.

Never raises into the MCP server: a down collector must not break tools.
"""

from __future__ import annotations

import atexit
import json
import math
import os
import threading
import time
import urllib.error
import urllib.request
import weakref
from collections import deque
from collections.abc import Callable
from typing import Any

from .exit import install_sigterm_flush

HTTP_TIMEOUT = 10.0
EXIT_FLUSH_SECONDS = 2.0  # exit is never held longer than this

# post(url, body, headers, timeout) -> (HTTP status, response body). Raises on network errors.
PostFn = Callable[[str, bytes, dict[str, str], float], tuple[int, bytes]]


def urllib_post(url: str, body: bytes, headers: dict[str, str], timeout: float) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return int(res.status), res.read()
    except urllib.error.HTTPError as err:
        return int(err.code), b""


def _finite(value: Any) -> Any:
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: _finite(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_finite(v) for v in value]
    return value


def encode(batch: list[dict[str, Any]]) -> bytes:
    """JSON the collector can parse: NaN and Infinity are not JSON, so they are sent as text."""
    try:
        return json.dumps({"events": batch}, default=str, allow_nan=False).encode()
    except ValueError:
        return json.dumps({"events": _finite(batch)}, default=str, allow_nan=False).encode()


class Sender:
    def __init__(
        self,
        endpoint: str,
        api_key: str,
        flush_interval: float = 2.0,
        max_batch: int = 50,
        max_queue: int = 10_000,
        post: PostFn | None = None,
        on_error: Callable[[BaseException], None] | None = None,
        backoff: float = 0.25,
    ) -> None:
        self.url = endpoint.rstrip("/") + "/v1/events"
        self.api_key = api_key
        self.max_batch = max(1, max_batch)
        self.max_queue = max_queue
        self.post = post or urllib_post
        self.on_error = on_error
        self.backoff = backoff
        self.dropped = 0
        self._interval = flush_interval
        self._queue: deque[dict[str, Any]] = deque()
        self._deadline: float | None = None  # set by close(): nothing is sent after it
        self._start()
        if hasattr(os, "register_at_fork"):
            ref = weakref.ref(self)
            os.register_at_fork(after_in_child=lambda: (s := ref()) and s._start())

    def _start(self) -> None:
        self._lock = threading.Lock()
        self._send_lock = threading.Lock()  # one batch in flight at a time
        self._wake = threading.Event()
        self._closed = threading.Event()
        self._thread = threading.Thread(target=self._run, name="agenttrail-sender", daemon=True)
        self._thread.start()

    def push(self, event: dict[str, Any]) -> None:
        with self._lock:
            if len(self._queue) >= self.max_queue:
                self._queue.popleft()
                self.dropped += 1
            self._queue.append(event)
            full = len(self._queue) >= self.max_batch
        if full:
            self._wake.set()

    def _run(self) -> None:
        while not self._closed.is_set():
            # flush_interval <= 0 means: only when a batch is full or flush() is called
            self._wake.wait(self._interval if self._interval > 0 else None)
            self._wake.clear()
            if self._closed.is_set():
                return
            self.flush()

    def _left(self) -> float | None:
        return None if self._deadline is None else self._deadline - time.monotonic()

    def flush(self, wait: float | None = None) -> None:
        """Sends everything queued so far. Blocks until done or past the close deadline; never raises.

        `wait` bounds how long to wait for a send already in flight on the background thread.
        """
        if not self._send_lock.acquire(timeout=-1 if wait is None else max(0.0, wait)):
            return  # the background thread holds it and stops at the deadline on its own
        try:
            while True:
                with self._lock:
                    if not self._queue:
                        return
                    left = self._left()
                    if left is not None and left <= 0:
                        self.dropped += len(self._queue)
                        self._queue.clear()
                        return
                    batch = [self._queue.popleft() for _ in range(min(self.max_batch, len(self._queue)))]
                self._send(batch)
        finally:
            self._send_lock.release()

    def _report(self, err: BaseException) -> None:
        if self.on_error:
            try:
                self.on_error(err)
            except Exception:
                pass

    def _rejected(self, body: bytes) -> list[Any]:
        try:
            rejected = json.loads(body or b"{}").get("rejected") or []
            return rejected if isinstance(rejected, list) else []
        except Exception:
            return []

    def _send(self, batch: list[dict[str, Any]]) -> None:
        body = encode(batch)
        headers = {"content-type": "application/json", "authorization": f"Bearer {self.api_key}"}
        for attempt in range(3):
            left = self._left()
            if left is not None and left <= 0:
                break
            try:
                status, reply = self.post(self.url, body, headers, HTTP_TIMEOUT if left is None else min(HTTP_TIMEOUT, left))
                if 200 <= status < 300:
                    rejected = self._rejected(reply)
                    if rejected:
                        self._drop(len(rejected))
                        self._report(RuntimeError(f"agenttrail: collector rejected {len(rejected)} events: {rejected[:3]}"))
                    return
                if 400 <= status < 500 and status != 429:
                    # a bad key or bad data will not get better by retrying
                    self._report(RuntimeError(f"agenttrail: collector refused the batch (HTTP {status})"))
                    break
                if attempt == 2:
                    self._report(RuntimeError(f"agenttrail: collector failed (HTTP {status})"))
            except Exception as err:
                if attempt == 2:
                    self._report(err)
            if attempt < 2:
                pause = self.backoff * 2**attempt
                left = self._left()
                time.sleep(pause if left is None else max(0.0, min(pause, left)))
        # give up on this batch but keep the server running
        self._drop(len(batch))

    def _drop(self, n: int) -> None:
        with self._lock:
            self.dropped += n

    def flush_by(self, seconds: float) -> None:
        """Sends what is queued for at most `seconds`; whatever is left then counts as dropped. Keeps running."""
        self._deadline = time.monotonic() + seconds
        try:
            self.flush(wait=seconds)
        finally:
            if not self._closed.is_set():
                self._deadline = None

    def close(self, timeout: float = 5.0) -> None:
        """Sends what is left, for at most `timeout` seconds, then stops. Anything unsent counts as dropped."""
        if self._closed.is_set():
            return
        self._deadline = time.monotonic() + timeout
        self._closed.set()
        self._wake.set()
        self.flush(wait=timeout)
        self._thread.join(max(0.0, self._left() or 0.0))


# One sender per destination in a process, so a server built per request (stateless HTTP) still sends
# through one queue and one background thread.
_senders: dict[tuple[str, str], list[Any]] = {}  # (api_key, endpoint) -> [sender, users]
_senders_lock = threading.Lock()


class SenderLease:
    def __init__(self, key: tuple[str, str], sender: Sender) -> None:
        self.key = key
        self.sender = sender
        self._released = False

    def release(self, timeout: float = 5.0) -> None:
        """Flushes. The last lease on a sender closes it (at most `timeout` seconds) and removes it."""
        last = False
        with _senders_lock:
            if not self._released:
                self._released = True
                entry = _senders.get(self.key)
                if entry is not None and entry[0] is self.sender:
                    entry[1] -= 1
                    last = entry[1] == 0
                    if last:
                        del _senders[self.key]
        if last:
            self.sender.close(timeout)
        else:
            self.sender.flush(wait=timeout)


def _flush_all(seconds: float) -> None:
    end = time.monotonic() + seconds  # one limit for all senders together
    with _senders_lock:
        senders = [entry[0] for entry in _senders.values()]
    for sender in senders:
        sender.flush_by(max(0.0, end - time.monotonic()))


def lease_sender(endpoint: str, api_key: str, **options: Any) -> SenderLease:
    """Shares a sender with every other caller for the same key and endpoint. Sending options come from the
    first caller."""
    key = (api_key, endpoint.rstrip("/"))
    with _senders_lock:
        entry = _senders.get(key)
        if entry is None:
            sender = Sender(endpoint, api_key, **options)
            atexit.register(sender.close, EXIT_FLUSH_SECONDS)
            install_sigterm_flush(_flush_all, EXIT_FLUSH_SECONDS)
            entry = _senders[key] = [sender, 0]
        entry[1] += 1
        return SenderLease(key, entry[0])
