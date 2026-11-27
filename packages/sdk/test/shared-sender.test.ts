import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { instrument, type InstrumentOptions, type Trail } from "../src/index.js";

function collector() {
  const batches: any[] = [];
  const fetchImpl = (async (_url: string, init: any) => {
    batches.push(JSON.parse(init.body));
    return new Response("{}", { status: 202 });
  }) as unknown as typeof fetch;
  return { batches, fetchImpl, events: () => batches.flatMap((b) => b.events) };
}

// the stateless pattern: a fresh server per request, instrumented each time
async function serveOneRequest(opts: InstrumentOptions): Promise<Trail> {
  const server = new McpServer({ name: "per-request", version: "1" });
  const trail = instrument(server, opts);
  server.tool("ping", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  await client.callTool({ name: "ping", arguments: {} });
  await client.close();
  return trail;
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("one sender per destination", () => {
  it("50 per-request instrument() calls send through one queue in batches, not 50 POSTs", async () => {
    const col = collector();
    const opts = { apiKey: "shared-50", fetchImpl: col.fetchImpl, flushIntervalMs: 0, maxBatch: 50 };
    const trails: Trail[] = [];
    for (let i = 0; i < 50; i++) trails.push(await serveOneRequest(opts));
    await trails[0].flush();
    expect(col.events()).toHaveLength(50);
    expect(col.batches).toHaveLength(1);
    await Promise.all(trails.map((t) => t.close()));
  });

  it("closing one Trail does not stop delivery for the others", async () => {
    const col = collector();
    const opts = { apiKey: "shared-close", fetchImpl: col.fetchImpl, flushIntervalMs: 50 };
    const server = new McpServer({ name: "long-lived", version: "1" });
    const second = instrument(server, opts);
    server.tool("ping", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);

    const first = await serveOneRequest(opts);
    await first.close();
    await first.close();
    await client.callTool({ name: "ping", arguments: {} });
    await settle(400);
    expect(col.events()).toHaveLength(2);
    await second.close();
  });

  it("the last close stops the shared timer, and a later instrument() starts a fresh sender", async () => {
    const col = collector();
    const opts = { apiKey: "shared-last", fetchImpl: col.fetchImpl, flushIntervalMs: 50 };
    const trail = await serveOneRequest(opts);
    await trail.close();
    expect(col.events()).toHaveLength(1);
    const again = await serveOneRequest(opts);
    await settle(400);
    expect(col.events()).toHaveLength(2);
    await again.close();
  });

  it("a different key or fetch is a different destination", async () => {
    const a = collector();
    const b = collector();
    const ta = await serveOneRequest({ apiKey: "dest", fetchImpl: a.fetchImpl, flushIntervalMs: 0 });
    const tb = await serveOneRequest({ apiKey: "dest", fetchImpl: b.fetchImpl, flushIntervalMs: 0 });
    const tc = await serveOneRequest({ apiKey: "dest-2", fetchImpl: a.fetchImpl, flushIntervalMs: 0 });
    await Promise.all([ta.close(), tb.close(), tc.close()]);
    expect(a.events()).toHaveLength(2);
    expect(b.events()).toHaveLength(1);
    expect(a.batches).toHaveLength(2);
  });
});
