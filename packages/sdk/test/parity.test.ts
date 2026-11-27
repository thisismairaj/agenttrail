import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { instrument, redactString, type Trail } from "../src/index.js";

function collector(reply: (body: any) => Response = () => new Response("{}", { status: 202 })) {
  const batches: any[] = [];
  const fetchImpl = (async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    batches.push(body);
    return reply(body);
  }) as unknown as typeof fetch;
  return { batches, fetchImpl, events: () => batches.flatMap((b) => b.events) };
}

async function inMemory(server: McpServer) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("redaction parity with the Python SDK", () => {
  it("keeps the separator after a masked card number", () => {
    expect(redactString("card 4111 1111 1111 1111 declined")).toBe("card [card] declined");
    expect(redactString("card 4111-1111-1111-1111")).toBe("card [card]");
  });

  it("masks error text before cutting it, so a value cut in half cannot slip past", async () => {
    const col = collector();
    const server = new McpServer({ name: "s", version: "1" });
    const trail = instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0 });
    server.tool("boom", {}, async () => {
      throw new Error("ali@example.com ".repeat(40));
    });
    await (await inMemory(server)).callTool({ name: "boom", arguments: {} });
    await trail.flush();
    const error = col.events()[0].error as string;
    expect(error.length).toBeLessThanOrEqual(500);
    expect(error).not.toContain("@");
  });

  it("masks values under secret keys where they reappear in error text", async () => {
    const col = collector();
    const server = new McpServer({ name: "s", version: "1" });
    const trail = instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0 });
    server.tool("unlock", { pin: z.string() }, async ({ pin }) => {
      throw new Error(`wrong pin '${pin}'`);
    });
    await (await inMemory(server)).callTool({ name: "unlock", arguments: { pin: "98x7-secret" } });
    await trail.flush();
    const [ev] = col.events();
    expect(ev.args).toEqual({ pin: "[redacted]" });
    expect(ev.error).toContain("wrong pin '[redacted]'");
    expect(ev.error).not.toContain("98x7-secret");
  });

  it("replaces arguments over 32 KB with a size note instead of sending them", async () => {
    const col = collector();
    const server = new McpServer({ name: "s", version: "1" });
    const trail = instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0 });
    server.tool("upload", { data: z.string() }, async () => ({ content: [{ type: "text", text: "ok" }] }));
    await (await inMemory(server)).callTool({ name: "upload", arguments: { data: "a".repeat(40_000) } });
    await trail.flush();
    expect(Object.keys(col.events()[0].args)).toEqual(["[truncated]"]);
  });
});

describe("delivery parity with the Python SDK", () => {
  async function oneCall(col: ReturnType<typeof collector>) {
    const errors: unknown[] = [];
    const server = new McpServer({ name: "s", version: "1" });
    const trail = instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0, onError: (e) => errors.push(e) });
    server.tool("ping", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
    await (await inMemory(server)).callTool({ name: "ping", arguments: {} });
    await trail.flush();
    return { trail, errors };
  }

  it("counts a batch refused with a 4xx as dropped, without retrying", async () => {
    const col = collector(() => new Response('{"error":"unknown API key"}', { status: 401 }));
    const { trail, errors } = await oneCall(col);
    expect(col.batches).toHaveLength(1);
    expect(trail.dropped).toBe(1);
    expect(String(errors[0])).toContain("HTTP 401");
  });

  it("counts events listed in the collector's rejected[] as dropped and reports them", async () => {
    const col = collector(() => new Response(JSON.stringify({ stored: 0, rejected: [{ index: 0, problem: "args larger than 32 KB" }] }), { status: 202 }));
    const { trail, errors } = await oneCall(col);
    expect(trail.dropped).toBe(1);
    expect(String(errors[0])).toContain("32 KB");
  });

  it("drops nothing when the collector stores everything", async () => {
    const col = collector(() => new Response(JSON.stringify({ stored: 1, duplicates: 0, rejected: [] }), { status: 202 }));
    const { trail, errors } = await oneCall(col);
    expect(trail.dropped).toBe(0);
    expect(errors).toEqual([]);
  });
});

describe("session ids over streamable HTTP", () => {
  let http: HttpServer | undefined;
  afterEach(() => http?.close());

  // Stateful: one server and transport. Stateless: the SDK's documented pattern, a new server and transport per request.
  async function serve(sessionIdGenerator: (() => string) | undefined) {
    const col = collector();
    const trails: Trail[] = [];
    const connected = async () => {
      const server = new McpServer({ name: "s", version: "1" });
      trails.push(instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0 }));
      server.tool("ping", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator });
      await server.connect(transport);
      return transport;
    };
    const shared = sessionIdGenerator ? await connected() : null;
    http = createServer(async (req, res) => {
      const transport = shared ?? (await connected());
      await transport.handleRequest(req, res);
    });
    await new Promise<void>((r) => http!.listen(0, "127.0.0.1", r));
    const url = new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`);
    const call = async () => {
      const clientTransport = new StreamableHTTPClientTransport(url);
      const client = new Client({ name: "c", version: "1" });
      await client.connect(clientTransport);
      await client.callTool({ name: "ping", arguments: {} });
      const sessionId = clientTransport.sessionId;
      await client.close();
      return sessionId;
    };
    const trail = { flush: () => Promise.all(trails.map((t) => t.flush())) };
    return { col, trail, call };
  }

  it("uses the transport session id when the server hands one out", async () => {
    const { col, trail, call } = await serve(() => randomUUID());
    const sid = await call();
    await trail.flush();
    expect(sid).toBeTruthy();
    expect(col.events()[0].session_id).toBe(sid);
  });

  it("sends no session id from a stateless HTTP server instead of lumping every client into one", async () => {
    const { col, trail, call } = await serve(undefined);
    await call();
    await trail.flush();
    expect(col.events()).toHaveLength(1);
    expect(col.events()[0].session_id).toBeNull();
  });

  it("keeps one id per in-memory connection", async () => {
    const col = collector();
    const server = new McpServer({ name: "s", version: "1" });
    const trail = instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0 });
    server.tool("ping", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
    const client = await inMemory(server);
    await client.callTool({ name: "ping", arguments: {} });
    await client.callTool({ name: "ping", arguments: {} });
    await trail.flush();
    const [a, b] = col.events();
    expect(a.session_id).toMatch(/^conn-/);
    expect(b.session_id).toBe(a.session_id);
  });
});
