import json
import time

import pytest
from conftest import FakeCollector

from agenttrail.transport import Sender


def event(**kw):
    return {"id": "e", "tool": "t", **kw}


def sender(col, **kw):
    errors = []
    s = Sender(col.url, "k", flush_interval=0, backoff=0.01, on_error=errors.append, **kw)
    return s, errors


@pytest.mark.parametrize("status", [503, 429])
def test_retries_three_times_then_drops(status):
    col = FakeCollector(status=status)
    s, errors = sender(col)
    s.push(event())
    s.flush()
    col.stop()
    assert len(col.requests) == 3
    assert s.dropped == 1 and len(errors) == 1


def test_a_retry_that_succeeds_drops_nothing():
    col = FakeCollector(statuses=[503, 200])
    s, errors = sender(col)
    s.push(event())
    s.flush()
    col.stop()
    assert len(col.requests) == 2
    assert s.dropped == 0 and errors == []


def test_nan_does_not_lose_the_batch(collector):
    s, errors = sender(collector)
    s.push(event(args={"x": float("nan"), "y": float("inf")}))
    s.push(event(args={"x": 1}))
    s.flush()
    assert errors == [] and s.dropped == 0
    assert [e["args"] for e in collector.events()] == [{"x": "nan", "y": "inf"}, {"x": 1}]


def test_events_the_collector_rejects_count_as_dropped():
    col = FakeCollector(status=202, reply={"stored": 1, "rejected": [{"index": 1, "problem": "args larger than 32 KB"}]})
    s, errors = sender(col)
    s.push(event())
    s.push(event())
    s.flush()
    col.stop()
    assert s.dropped == 1
    assert "32 KB" in str(errors[0])


def test_close_gives_up_at_its_deadline_on_a_hanging_collector():
    col = FakeCollector(delay=3.0)
    s, _ = sender(col, max_batch=1)
    for _ in range(5):
        s.push(event())
    started = time.monotonic()
    s.close(timeout=0.5)
    took = time.monotonic() - started
    col.stop()
    assert took < 1.5, f"close took {took:.1f}s"
    assert s.dropped == 5
