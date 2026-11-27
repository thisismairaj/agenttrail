"""Run by test_sigterm.py in its own process: makes three tool calls, then receives SIGTERM."""

import os
import signal
import sys

sys.path.insert(0, os.path.dirname(__file__))

import anyio  # noqa: E402
from conftest import connect, high_level  # noqa: E402

from agenttrail import instrument  # noqa: E402

mode = sys.argv[1]
if mode == "chain":
    def previous(signum, frame):
        print("previous handler ran", flush=True)
        os._exit(7)

    signal.signal(signal.SIGTERM, previous)
elif mode == "ignore":
    signal.signal(signal.SIGTERM, signal.SIG_IGN)

server = high_level("sigterm", "1")
instrument(server, api_key="k", endpoint=os.environ["AGENTTRAIL_ENDPOINT"], flush_interval=60)


@server.tool()
async def ping() -> str:
    return "pong"


async def main():
    async with connect(server) as client:
        for _ in range(3):
            await client.call_tool("ping", {})


anyio.run(main)
if mode == "wait":
    import time

    print("ready", flush=True)
    time.sleep(30)
signal.raise_signal(signal.SIGTERM)
print("still running", flush=True)
