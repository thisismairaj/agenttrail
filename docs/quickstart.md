# Quickstart

Record every tool call your MCP server handles, then use it from Claude Desktop, Cursor or Codex. About 15 minutes.

You need: a running collector, an MCP server built with the official TypeScript SDK (`@modelcontextprotocol/sdk`) or
Python SDK (`mcp`), and the project's API key.

The SDKs are not on npm or PyPI yet. The steps below install them from a checkout of this repository, written
`<agenttrail>` (for example `/home/you/agenttrail` or `C:/code/agenttrail`).

## 1. Start a collector

For a local trial, from `<agenttrail>`:

```sh
npm install
npm run dev     # http://localhost:8787, prints the API key once
```

For a real deployment (Docker, Postgres, HTTPS) see [deploy.md](deploy.md). Keep the API key: it goes into
`AGENTTRAIL_KEY` below.

## 2a. Instrument a TypeScript server

```sh
mkdir payments-ops && cd payments-ops
npm init -y && npm pkg set type=module
npm install @modelcontextprotocol/sdk zod tsx <agenttrail>/packages/sdk
```

`server.ts`:

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { instrument } from "@agenttrail/sdk";

const server = new McpServer({ name: "payments-ops", version: "1.0.0" });
instrument(server, {
  apiKey: process.env.AGENTTRAIL_KEY!,
  endpoint: process.env.AGENTTRAIL_ENDPOINT ?? "http://localhost:8787",
});

server.tool("lookup_customer", { email: z.string() }, async ({ email }) => ({
  content: [{ type: "text", text: `customer C-1042 (${email})` }],
}));

await server.connect(new StdioServerTransport());
```

The SDK sends events in batches every 2 seconds, and sends what is still queued when the server exits (when the
client closes stdin, on normal exit, and on SIGINT or SIGTERM), waiting at most 2 seconds. A server that calls
process.exit() itself should await trail.close() first. On Windows a SIGTERM from another process cannot be caught.

## 2b. Instrument a Python server

```sh
mkdir payments-ops && cd payments-ops
uv venv .venv
uv pip install <agenttrail>/packages/sdk-python   # into ./.venv; pulls in the mcp package
```

`server.py` (mcp 2.x; on mcp 1.x use `from mcp.server.fastmcp import FastMCP` and `FastMCP("payments-ops")`):

```python
import os

from mcp.server.mcpserver import MCPServer

from agenttrail import instrument

server = MCPServer("payments-ops", version="1.0.0")
instrument(
    server,
    api_key=os.environ["AGENTTRAIL_KEY"],
    endpoint=os.environ.get("AGENTTRAIL_ENDPOINT", "http://localhost:8787"),
)


@server.tool()
def lookup_customer(email: str) -> str:
    return f"customer C-1042 ({email})"


if __name__ == "__main__":
    server.run()  # stdio
```

The Python SDK also sends what is queued when the process exits.

## 3. Connect an MCP client

Each client starts your server itself, over stdio, with the environment you give it. Use absolute paths, because the
client does not start the server in your project folder.

The command for each server:

- **TypeScript:** `node` with the args `["<project>/node_modules/tsx/dist/cli.mjs", "<project>/server.ts"]`.
- **Python:** `<project>/.venv/bin/python` (on Windows `<project>/.venv/Scripts/python.exe`) with the args
  `["<project>/server.py"]`.

The examples below use the TypeScript command. For Python, swap in the Python command and args.

### Claude Desktop

Settings, Developer, Edit Config opens `claude_desktop_config.json` (macOS:
`~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`). Add:

```json
{
  "mcpServers": {
    "payments-ops": {
      "command": "node",
      "args": ["/home/you/payments-ops/node_modules/tsx/dist/cli.mjs", "/home/you/payments-ops/server.ts"],
      "env": {
        "AGENTTRAIL_KEY": "at_...",
        "AGENTTRAIL_ENDPOINT": "https://audit.your-company.com"
      }
    }
  }
}
```

Quit Claude Desktop fully and open it again. The tools appear in the chat's tools menu.

### Cursor

The same JSON goes in `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` in one project:

```json
{
  "mcpServers": {
    "payments-ops": {
      "command": "node",
      "args": ["/home/you/payments-ops/node_modules/tsx/dist/cli.mjs", "/home/you/payments-ops/server.ts"],
      "env": {
        "AGENTTRAIL_KEY": "at_...",
        "AGENTTRAIL_ENDPOINT": "https://audit.your-company.com"
      }
    }
  }
}
```

Cursor can also read the key from your shell instead of the file: `"AGENTTRAIL_KEY": "${env:AGENTTRAIL_KEY}"`.
Cursor's settings show whether the server is connected.

### Codex

Add the server with the CLI:

```sh
codex mcp add payments-ops \
  --env AGENTTRAIL_KEY=at_... \
  --env AGENTTRAIL_ENDPOINT=https://audit.your-company.com \
  -- node /home/you/payments-ops/node_modules/tsx/dist/cli.mjs /home/you/payments-ops/server.ts
```

or write it in `~/.codex/config.toml` yourself:

```toml
[mcp_servers.payments-ops]
command = "node"
args = ["/home/you/payments-ops/node_modules/tsx/dist/cli.mjs", "/home/you/payments-ops/server.ts"]

[mcp_servers.payments-ops.env]
AGENTTRAIL_KEY = "at_..."
AGENTTRAIL_ENDPOINT = "https://audit.your-company.com"
```

`codex mcp list`, or `/mcp` inside Codex, shows whether it loaded.

## 4. Check that it works

Ask the agent to look up a customer by email, then open the collector's dashboard and log in with the API key. The
session shows the client name, the `lookup_customer` call, and the email masked as `[email]`.

From the command line:

```sh
curl -H "authorization: Bearer $AGENTTRAIL_KEY" https://audit.your-company.com/v1/verify
# {"ok":true,"checked":1,"startsAfterSeq":0,"brokenAtSeq":null,"reason":null}
curl -H "authorization: Bearer $AGENTTRAIL_KEY" https://audit.your-company.com/v1/head
# {"seq":1,"hash":"..."}   keep this somewhere the database admins cannot write
```

## Next

- **Who asked.** Over stdio the session has no logged-in user. Pass `identify` (TypeScript) or `identify=` (Python)
  to record the end user from your own auth, for example on an HTTP server.
- **More masking.** `redactKeys` (TypeScript) or `redact_keys` (Python) adds argument names to mask.
- **Alerts and retention.** Set them on the dashboard's Alerts page.
- **Production.** [deploy.md](deploy.md): Postgres, HTTPS, the signing key, backups.
