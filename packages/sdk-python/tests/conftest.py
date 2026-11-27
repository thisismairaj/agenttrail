"""Hides the differences between mcp 1.x and 2.x, and runs a fake collector over real HTTP."""

from __future__ import annotations

import json
import threading
import time
from contextlib import asynccontextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.metadata import version
from typing import Any

import pytest
from mcp import types

MCP2 = int(version("mcp").split(".")[0]) >= 2
CLIENT = types.Implementation(name="claude-desktop", version="9.9")


@pytest.fixture
def anyio_backend():
    return "asyncio"


def high_level(name: str, ver: str):
    if MCP2:
        from mcp.server.mcpserver import MCPServer

        return MCPServer(name, version=ver)
    from mcp.server.fastmcp import FastMCP

    server = FastMCP(name)
    server._mcp_server.version = ver
    return server


def low_level(name: str, ver: str):
    from mcp.server.lowlevel import Server

    return Server(name, version=ver)


def add_low_level_tools(server, tools: dict[str, Any]) -> None:
    """tools maps a name to an async fn(arguments) that returns text or raises."""
    is_error_field = "is_error" if MCP2 else "isError"
    schema_field = "input_schema" if MCP2 else "inputSchema"

    async def call(name: str, arguments: dict | None) -> types.CallToolResult:
        try:
            text = await tools[name](arguments or {})
            return types.CallToolResult(content=[types.TextContent(type="text", text=text)])
        except Exception as err:
            return types.CallToolResult(content=[types.TextContent(type="text", text=str(err))], **{is_error_field: True})

    async def list_tools(*_a) -> types.ListToolsResult:
        return types.ListToolsResult(tools=[types.Tool(name=n, **{schema_field: {"type": "object"}}) for n in tools])

    if MCP2:
        server.add_request_handler("tools/list", types.PaginatedRequestParams, lambda ctx, p: list_tools())
        server.add_request_handler("tools/call", types.CallToolRequestParams, lambda ctx, p: call(p.name, p.arguments))
    else:
        server.list_tools()(list_tools)
        server.call_tool(validate_input=False)(call)


@asynccontextmanager
async def connect(server, mode: str = "auto"):
    """mode only matters on mcp 2.x: "legacy" is the initialize handshake, "auto" picks the stateless protocol."""
    if MCP2:
        from mcp import Client

        async with Client(server, client_info=CLIENT, mode=mode) as client:
            yield client
    else:
        from mcp.shared.memory import create_connected_server_and_client_session

        async with create_connected_server_and_client_session(server, client_info=CLIENT) as client:
            yield client


def is_error(result) -> bool:
    return bool(getattr(result, "is_error", None) or getattr(result, "isError", None))


class FakeCollector:
    """statuses are answered in turn (the last one repeats); delay holds each answer; reply is the JSON body."""

    def __init__(self, status: int = 200, statuses: list[int] | None = None, delay: float = 0.0, reply: dict | None = None):
        self.statuses = list(statuses or [status])
        self.requests: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers["content-length"]))
                outer.requests.append({"path": self.path, "auth": self.headers["authorization"], "body": json.loads(body)})
                status = outer.statuses.pop(0) if len(outer.statuses) > 1 else outer.statuses[0]
                time.sleep(delay)
                self.send_response(status)
                self.end_headers()
                self.wfile.write(json.dumps(reply or {}).encode())

            def log_message(self, *a):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def events(self) -> list[dict]:
        return [e for r in self.requests for e in r["body"]["events"]]

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


MODES = ["legacy", "auto"] if MCP2 else ["legacy"]


@pytest.fixture
def collector():
    c = FakeCollector()
    yield c
    c.stop()
