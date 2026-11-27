# @agenttrail/sdk

Records every tool call on a TypeScript MCP server (`McpServer` or the low-level `Server` from
`@modelcontextprotocol/sdk`) and sends it to an agenttrail collector, with personal data masked first.

```sh
npm install @agenttrail/sdk
```

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { instrument } from "@agenttrail/sdk";

const server = new McpServer({ name: "payments-ops", version: "1.0.0" });
instrument(server, {
  apiKey: process.env.AGENTTRAIL_KEY!,
  endpoint: "https://your-collector.example.com",
  identify: (extra) => extra.authInfo?.clientId, // optional: the end user behind the session
});
// register tools as usual, before or after instrument()
```

Needs Node 20 or newer and `@modelcontextprotocol/sdk` 1.10 or newer. The SDK never throws into your server: if
the collector is down, tools keep working and events are dropped after three tries.

## One sender per collector

Every `instrument()` call with the same `apiKey`, `endpoint` and `fetchImpl` in a process shares one sender:
one queue and one timer. A server built per request (the stateless streamable HTTP pattern) therefore still
sends in batches. `flush()` sends the shared queue, and `dropped` counts for every server on it. `close()`
flushes, and only the last Trail on a sender stops its timer.

The sending options (`flushIntervalMs`, `maxBatch`, `maxQueue`, `onError`) come from the first `instrument()`
call for that destination; later calls do not change them. A different `fetchImpl` counts as a different
destination, so tests with their own fake fetch never share a queue.

## On exit

The shared senders flush once, for at most 2 seconds, when the process is about to end: on `beforeExit`, on
SIGINT and SIGTERM (the signal is raised again afterwards when nothing else handles it, so the process still
exits), and as soon as a stdio server's input ends. A stdio client ends the server's input and waits about 2
seconds before it sends SIGTERM, which on Windows ends the process without running any handler, so the
input-end flush is the one that matters there. A server that calls `process.exit()` itself skips all of this:
call `await trail.close()` first.
