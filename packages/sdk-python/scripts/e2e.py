"""Sends real tool calls through an instrumented server to a running collector, then checks /v1/verify.

    python scripts/e2e.py http://localhost:8788 <api key>
"""

import json
import sys
import urllib.request

import anyio
from mcp import types

from agenttrail import instrument


def server_and_client():
    try:
        from mcp import Client
        from mcp.server.mcpserver import MCPServer

        server = MCPServer("payments-ops", version="1.0.0")
        return server, lambda: Client(server, client_info=types.Implementation(name="e2e", version="1"))
    except ImportError:
        from mcp.server.fastmcp import FastMCP
        from mcp.shared.memory import create_connected_server_and_client_session

        server = FastMCP("payments-ops")
        info = types.Implementation(name="e2e", version="1")
        return server, lambda: create_connected_server_and_client_session(server, client_info=info)


async def main(endpoint: str, key: str) -> None:
    server, client = server_and_client()
    trail = instrument(server, api_key=key, endpoint=endpoint, identify=lambda ctx: "ops-user-1")

    @server.tool()
    async def refund(order_id: str, amount: int, customer_email: str) -> str:
        return f"refunded {amount} on {order_id}"

    @server.tool()
    async def charge(card: str) -> str:
        raise ValueError(f"card {card} declined")

    async with client() as c:
        for i in range(3):
            await c.call_tool("refund", {"order_id": f"A{i}", "amount": 10 * i, "customer_email": "ali@example.com"})
        await c.call_tool("charge", {"card": "4111 1111 1111 1111"})
    await trail.close()
    assert trail.dropped == 0, f"dropped {trail.dropped}"

    def get(path: str):
        req = urllib.request.Request(endpoint + path, headers={"authorization": f"Bearer {key}"})
        with urllib.request.urlopen(req) as res:
            return res.read().decode()

    verify = json.loads(get("/v1/verify"))
    print("verify:", verify)
    assert verify["ok"], verify
    rows = [json.loads(line) for line in get("/v1/export").splitlines() if line.strip()]
    rows = [r for r in rows if r["session_id"] == rows[-1]["session_id"]]
    assert [r["tool"] for r in rows] == ["refund", "refund", "refund", "charge"], rows
    for r in rows:
        print(r["seq"], r["tool"], r["status"], json.dumps(r["args"]), r["error"], r["user_id"], r["session_id"])
    assert "4111" not in json.dumps(rows) and "ali@example.com" not in json.dumps(rows)


if __name__ == "__main__":
    anyio.run(main, sys.argv[1], sys.argv[2])
