import asyncio

import pytest
from conftest import MCP2, MODES, FakeCollector, add_low_level_tools, connect, high_level, is_error, low_level

from agenttrail import instrument

pytestmark = pytest.mark.anyio


async def refund(args):
    return f"refunded {args['amount']} on {args['orderId']}"


async def fail(args):
    raise ValueError("card 4111 1111 1111 1111 declined for ali@example.com")


def add_tools(kind: str, server) -> None:
    if kind == "low":
        add_low_level_tools(server, {"refund": refund, "fail": fail})
        return

    @server.tool(name="refund")
    async def _refund(orderId: str, amount: int, note: str | None = None) -> str:  # noqa: N803
        return await refund({"orderId": orderId, "amount": amount})

    @server.tool(name="fail")
    async def _fail() -> str:
        return await fail({})


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("kind", ["high", "low"])
@pytest.mark.parametrize("before", [True, False], ids=["instrumented-before-tools", "instrumented-after-tools"])
async def test_records_ok_and_error_calls(kind, before, mode, collector):
    make = high_level if kind == "high" else low_level
    server = make("payments-mcp", "1.2.0")
    opts = dict(api_key="k", endpoint=collector.url, flush_interval=0)
    if before:
        trail = instrument(server, identify=lambda ctx: "user-7", **opts)
    add_tools(kind, server)
    if not before:
        trail = instrument(server, **opts)

    async with connect(server, mode) as client:
        ok = await client.call_tool("refund", {"orderId": "A1", "amount": 25, "note": "mail ali@example.com"})
        assert ok.content[0].text == "refunded 25 on A1"
        bad = await client.call_tool("fail", {})
        assert is_error(bad)
    await trail.flush()

    assert collector.requests[0]["path"] == "/v1/events"
    assert collector.requests[0]["auth"] == "Bearer k"
    evs = collector.events()
    assert len(evs) == 2
    r, f = evs
    assert r["tool"] == "refund"
    assert r["status"] == "ok" and r["error"] is None
    assert r["args"] == {"orderId": "A1", "amount": 25, "note": "mail [email]"}
    assert r["server_name"] == "payments-mcp" and r["server_version"] == "1.2.0"
    assert r["client_name"] == "claude-desktop" and r["client_version"] == "9.9"
    assert isinstance(r["duration_ms"], int) and r["duration_ms"] >= 0
    assert r["session_id"].startswith("conn-")  # in-memory transports carry no session id
    assert f["session_id"] == r["session_id"]
    assert len(r["id"]) == 36 and r["ts"].endswith("Z")
    assert r["user_id"] == ("user-7" if before else None)
    assert f["tool"] == "fail" and f["status"] == "error"
    assert "[card]" in f["error"] and "[email]" in f["error"] and "4111" not in f["error"]
    await trail.close()


@pytest.mark.parametrize("mode", MODES)
async def test_session_per_connection_or_per_process_when_stateless(mode, collector):
    server = high_level("s", "1")
    trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0)
    add_tools("high", server)
    for _ in range(2):
        async with connect(server, mode) as client:
            await client.call_tool("refund", {"orderId": "A1", "amount": 1})
    await trail.flush()
    a, b = collector.events()
    if mode == "legacy":
        assert a["session_id"] != b["session_id"], "each handshake connection is its own session"
    else:
        assert a["session_id"] == b["session_id"], "a stateless in-process server is one session"


async def test_never_breaks_the_server_when_the_collector_is_down():
    down = FakeCollector()
    down.stop()
    errors = []
    server = high_level("s", "1")
    trail = instrument(server, api_key="k", endpoint=down.url, flush_interval=0, on_error=errors.append)

    @server.tool()
    async def ping() -> str:
        return "pong"

    async with connect(server) as client:
        res = await client.call_tool("ping", {})
        assert res.content[0].text == "pong"
    await trail.flush()
    assert len(errors) == 1
    assert trail.dropped == 1


async def test_a_refused_batch_is_not_retried():
    col = FakeCollector(status=401)
    errors = []
    server = high_level("s", "1")
    trail = instrument(server, api_key="bad", endpoint=col.url, flush_interval=0, on_error=errors.append)

    @server.tool()
    async def ping() -> str:
        return "pong"

    async with connect(server) as client:
        await client.call_tool("ping", {})
    await trail.flush()
    col.stop()
    assert len(col.requests) == 1
    assert "HTTP 401" in str(errors[0])
    assert trail.dropped == 1


async def test_sends_in_batches_by_size_and_on_the_timer(collector):
    server = high_level("s", "1")
    trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0.2, max_batch=2)

    @server.tool()
    async def ping() -> str:
        return "pong"

    async with connect(server) as client:
        for _ in range(3):
            await client.call_tool("ping", {})
    for _ in range(50):
        if len(collector.events()) == 3:
            break
        await asyncio.sleep(0.05)
    assert len(collector.events()) == 3, "the timer sends the last event without an explicit flush"
    assert max(len(r["body"]["events"]) for r in collector.requests) <= 2
    await trail.close()


async def test_extra_redact_keys(collector):
    server = high_level("s", "1")
    trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0, redact_keys=["customer"])

    @server.tool()
    async def lookup(customerId: str, email: str) -> str:  # noqa: N803
        return "found"

    async with connect(server) as client:
        await client.call_tool("lookup", {"customerId": "c-1", "email": "a@b.co"})
    await trail.flush()
    assert collector.events()[0]["args"] == {"customerId": "[redacted]", "email": "[email]"}


async def test_masked_argument_values_do_not_come_back_in_the_error(collector):
    server = high_level("s", "1")
    trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0)

    @server.tool()
    async def unlock(pin: int) -> str:
        return "open"

    async with connect(server) as client:
        res = await client.call_tool("unlock", {"pin": "98x7-secret"})
        assert is_error(res)
    await trail.flush()
    ev = collector.events()[0]
    assert ev["args"] == {"pin": "[redacted]"}
    assert ev["status"] == "error" and "98x7-secret" not in ev["error"]


async def test_error_text_is_masked_before_it_is_cut(collector):
    server = high_level("s", "1")
    trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0)

    @server.tool()
    async def boom() -> str:
        raise ValueError("ali@example.com " * 40)

    async with connect(server) as client:
        await client.call_tool("boom", {})
    await trail.flush()
    error = collector.events()[0]["error"]
    assert len(error) <= 500 and "@" not in error


async def test_identify_may_be_async_and_may_fail(collector):
    async def who(ctx):
        return "user-async"

    def broken(ctx):
        raise RuntimeError("no auth")

    for ident, expected in [(who, "user-async"), (broken, None)]:
        server = high_level("s", "1")
        trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0, identify=ident)

        @server.tool()
        async def ping() -> str:
            return "pong"

        async with connect(server) as client:
            assert (await client.call_tool("ping", {})).content[0].text == "pong"
        await trail.flush()
        assert collector.events()[-1]["user_id"] == expected


async def test_oversized_arguments_are_replaced_not_rejected(collector):
    server = high_level("s", "1")
    trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0)

    @server.tool()
    async def upload(data: str) -> str:
        return "ok"

    async with connect(server) as client:
        await client.call_tool("upload", {"data": "a" * 40_000})
    await trail.flush()
    assert list(collector.events()[0]["args"]) == ["[truncated]"]


@pytest.mark.skipif(not MCP2, reason="MCPError is the mcp 2.x way for a handler to fail the request")
async def test_a_handler_that_raises_is_recorded_and_the_error_still_reaches_the_client(collector):
    from mcp.shared.exceptions import MCPError

    server = low_level("s", "1")

    async def call(ctx, params):
        raise MCPError(code=-32602, message="order A1 not found for ali@example.com")

    from mcp import types

    server.add_request_handler("tools/call", types.CallToolRequestParams, call)
    trail = instrument(server, api_key="k", endpoint=collector.url, flush_interval=0)
    async with connect(server, "legacy") as client:
        with pytest.raises(Exception, match="not found"):
            await client.call_tool("lookup", {})
    await trail.flush()
    ev = collector.events()[0]
    assert ev["status"] == "error" and "[email]" in ev["error"] and "ali@" not in ev["error"]
