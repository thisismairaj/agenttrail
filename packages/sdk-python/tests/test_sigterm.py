"""SIGTERM flushes the queue, then the signal does what it did before agenttrail was imported.

The child raises SIGTERM itself with signal.raise_signal, which runs Python handlers on every platform. On
Windows a SIGTERM sent from another process (os.kill, a supervisor) ends the process without running any
handler, so nothing can flush in that case: only atexit and explicit close() cover Windows.
"""

import os
import subprocess
import sys

import pytest

CHILD = os.path.join(os.path.dirname(__file__), "sigterm_child.py")


def run_child(mode: str, url: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "AGENTTRAIL_ENDPOINT": url}
    return subprocess.run([sys.executable, CHILD, mode], env=env, capture_output=True, text=True, timeout=60)


def test_default_action_still_ends_the_process_after_the_flush(collector):
    res = run_child("default", collector.url)
    assert len(collector.events()) == 3, res.stderr
    assert "still running" not in res.stdout
    assert res.returncode != 0


def test_a_previous_handler_still_runs_after_the_flush(collector):
    res = run_child("chain", collector.url)
    assert len(collector.events()) == 3, res.stderr
    assert "previous handler ran" in res.stdout
    assert res.returncode == 7


def test_an_ignored_sigterm_stays_ignored(collector):
    res = run_child("ignore", collector.url)
    assert len(collector.events()) == 3, res.stderr
    assert "still running" in res.stdout
    assert res.returncode == 0


@pytest.mark.skipif(sys.platform == "win32", reason="Windows ends the process on an outside SIGTERM without handlers")
def test_sigterm_from_another_process(collector):
    env = {**os.environ, "AGENTTRAIL_ENDPOINT": collector.url}
    proc = subprocess.Popen([sys.executable, CHILD, "wait"], env=env, stdout=subprocess.PIPE, text=True)
    assert proc.stdout.readline().strip() == "ready"
    proc.terminate()
    proc.wait(timeout=10)
    assert len(collector.events()) == 3
    assert proc.returncode == -15
