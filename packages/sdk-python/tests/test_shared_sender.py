import asyncio

import pytest
from conftest import FakeCollector, connect, high_level

from agenttrail import instrument

pytestmark = pytest.mark.anyio


def ping_server(name: str = "per-request"):
    server = high_level(name, "1")

    @server.tool()
    async def ping() -> str:
        return "pong"

    return server


async def serve_one_request(**opts):
    """The stateless pattern: a fresh server per request, instrumented each time."""
    server = ping_server()
    trail = instrument(server, **opts)
    async with connect(server) as client:
        await client.call_tool("ping", {})
    return trail


async def test_50_per_request_instrument_calls_send_through_one_queue_in_batches(collector):
    opts = dict(api_key="shared-50", endpoint=collector.url, flush_interval=0, max_batch=50)
    trails = [await serve_one_request(**opts) for _ in range(50)]
    await trails[0].flush()
    assert len(collector.events()) == 50
    assert len(collector.requests) == 1
    for t in trails:
        await t.close()


async def test_closing_one_trail_does_not_stop_delivery_for_the_others(collector):
    opts = dict(api_key="shared-close", endpoint=collector.url, flush_interval=0.05)
    server = ping_server("long-lived")
    second = instrument(server, **opts)
    async with connect(server) as client:
        first = await serve_one_request(**opts)
        await first.close()
        await first.close()
        await client.call_tool("ping", {})
        await asyncio.sleep(0.5)
    assert len(collector.events()) == 2, "the shared timer still sends after one Trail closed"
    await second.close()


async def test_the_last_close_stops_the_sender_and_a_later_instrument_starts_a_fresh_one(collector):
    opts = dict(api_key="shared-last", endpoint=collector.url, flush_interval=0.05)
    trail = await serve_one_request(**opts)
    await trail.close()
    assert len(collector.events()) == 1
    again = await serve_one_request(**opts)
    await asyncio.sleep(0.5)
    assert len(collector.events()) == 2
    await again.close()


async def test_a_different_key_or_endpoint_is_a_different_destination():
    a, b = FakeCollector(), FakeCollector()
    try:
        trails = [
            await serve_one_request(api_key="dest", endpoint=a.url, flush_interval=0),
            await serve_one_request(api_key="dest", endpoint=b.url, flush_interval=0),
            await serve_one_request(api_key="dest-2", endpoint=a.url, flush_interval=0),
        ]
        for t in trails:
            await t.close()
        assert len(a.events()) == 2 and len(b.events()) == 1
        assert sorted(r["auth"] for r in a.requests) == ["Bearer dest", "Bearer dest-2"]
    finally:
        a.stop()
        b.stop()
