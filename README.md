# agenttrail

An audit trail and analytics for what AI agents do through your MCP server.

- **Every tool call recorded:** who asked (user and agent client), which tool, the arguments, the result,
  how long it took.
- **Personal data stays home:** passwords, tokens, keys, PINs, emails, card numbers (Luhn-checked) and IBANs are
  masked inside your server before anything is sent, and masked again by the collector.
- **Tamper-evident:** each event is hash-chained to the one before it. `GET /v1/verify` re-checks the whole chain
  and names the first edited or missing event. `GET /v1/export` gives the full log as JSON lines.
- **Analytics:** calls, failures, median and p95 latency per tool, top errors, sessions with their tools.
- **Self-hostable:** one Node service and Postgres.

## Use it in an MCP server

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { instrument } from "@agenttrail/sdk";

const server = new McpServer({ name: "payments-ops", version: "1.0.0" });
instrument(server, {
  apiKey: process.env.AGENTTRAIL_KEY!,
  endpoint: "https://your-collector.example.com",
  identify: (extra) => extra.authInfo?.clientId, // optional: the end user behind the session
});
// register tools as usual
```

The SDK never throws into your server: if the collector is down, tools keep working and events are dropped
after three retries.

## Run the collector

```sh
npm install
npm run dev            # embedded Postgres in ./.pgdata, http://localhost:8787
# or with Postgres:
DATABASE_URL=postgres://... npm run dev
docker compose up      # Postgres + collector
```

On the first start it creates a project and prints its API key once (or uses `AGENTTRAIL_BOOTSTRAP_KEY`).
Open http://localhost:8787 and log in with that key.

`npm run demo` sends a few sessions from a pretend payments-operations server (needs `AGENTTRAIL_KEY`).

## Tests

```sh
npm test
```
