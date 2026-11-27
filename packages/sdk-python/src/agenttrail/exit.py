"""Flushes the shared senders when the process gets SIGTERM, then lets the signal do what it did before.

Normal interpreter exit is covered by atexit. SIGTERM's default action kills the process without running
atexit, so without this hook a server stopped by its supervisor loses whatever is still queued.
"""

from __future__ import annotations

import signal
import threading
from collections.abc import Callable
from typing import Any

_installed = False
_previous: Any = None


def install_sigterm_flush(flush_all: Callable[[float], None], seconds: float) -> None:
    """Installs the hook once, from the main thread only (Python allows signal handlers nowhere else)."""
    global _installed, _previous
    if _installed or not hasattr(signal, "SIGTERM") or threading.current_thread() is not threading.main_thread():
        return
    _installed = True
    _previous = signal.getsignal(signal.SIGTERM)

    def on_sigterm(signum: int, frame: Any) -> None:
        # Flush on another thread: the signal may have interrupted this one while it held a sender lock.
        worker = threading.Thread(target=flush_all, args=(seconds,), name="agenttrail-exit-flush", daemon=True)
        worker.start()
        worker.join(seconds + 0.5)
        if callable(_previous):
            _previous(signum, frame)
        elif _previous != signal.SIG_IGN:
            signal.signal(signum, signal.SIG_DFL)
            signal.raise_signal(signum)

    signal.signal(signal.SIGTERM, on_sigterm)
