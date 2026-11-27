import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { instrument, redact } from "../src/index.js";

function fakeCollector() {
  const batches: any[] = [];
  const fetchImpl = (async (_url: string, init: any) => {
    batches.push(JSON.parse(init.body));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  return { batches, fetchImpl, events: () => batches.flatMap((b) => b.events) };
}

async function setup(beforeTools: boolean) {
  const server = new McpServer({ name: "payments-mcp", version: "1.2.0" });
  const col = fakeCollector();
  let trail;
  if (beforeTools) trail = instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0, identify: () => "user-7" });
  server.tool("refund", { orderId: z.string(), amount: z.number(), note: z.string().optional() }, async ({ orderId, amount }) => ({
    content: [{ type: "text", text: `refunded ${amount} on ${orderId}` }],
  }));
  server.tool("fail", {}, async () => {
    throw new Error("card 4111 1111 1111 1111 declined for ali@example.com");
  });
  if (!beforeTools) trail = instrument(server, { apiKey: "k", fetchImpl: col.fetchImpl, flushIntervalMs: 0 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "claude-desktop", version: "9.9" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, col, trail: trail! };
}

describe("instrument", () => {
  for (const before of [true, false]) {
    it(`records tool calls (instrumented ${before ? "before" : "after"} tools are added)`, async () => {
      const { client, col, trail } = await setup(before);
      const ok = await client.callTool({ name: "refund", arguments: { orderId: "A1", amount: 25, note: "mail ali@example.com" } });
      expect((ok.content as any)[0].text).toBe("refunded 25 on A1");
      const bad = await client.callTool({ name: "fail", arguments: {} });
      expect(bad.isError).toBe(true);
      await trail.flush();
      const evs = col.events();
      expect(evs).toHaveLength(2);
      const [r, f] = evs;
      expect(r.tool).toBe("refund");
      expect(r.status).toBe("ok");
      expect(r.args).toEqual({ orderId: "A1", amount: 25, note: "mail [email]" });
      expect(r.server_name).toBe("payments-mcp");
      expect(r.client_name).toBe("claude-desktop");
      expect(r.duration_ms).toBeGreaterThanOrEqual(0);
      expect(r.session_id).toMatch(/^conn-/); // in-memory connections have no transport session id
      expect(f.session_id).toBe(r.session_id);
      if (before) expect(r.user_id).toBe("user-7");
      expect(f.status).toBe("error");
      expect(f.error).toContain("[card]");
      expect(f.error).toContain("[email]");
      expect(f.error).not.toContain("4111");
    });
  }

  it("never breaks the server when the collector is down", async () => {
    const server = new McpServer({ name: "s", version: "1" });
    const errors: unknown[] = [];
    const trail = instrument(server, {
      apiKey: "k",
      flushIntervalMs: 0,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
      onError: (e) => errors.push(e),
    });
    server.tool("ping", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const res = await client.callTool({ name: "ping", arguments: {} });
    expect((res.content as any)[0].text).toBe("pong");
    await trail.flush();
    expect(errors.length).toBe(1);
    expect(trail.dropped).toBe(1);
  }, 10_000);
});

describe("redact", () => {
  it("masks secret keys, emails, valid card numbers and IBANs, keeps the rest", () => {
    const out = redact({
      password: "hunter2",
      apiKey: "sk-1",
      nested: { Authorization: "Bearer x", list: ["pay 4242 4242 4242 4242", "order 1234 5678 9012 3456"] },
      iban: "PK36SCBL0000001123456702",
      text: "send to GB82WEST12345698765432 now",
      amount: 10,
    }) as any;
    expect(out.password).toBe("[redacted]");
    expect(out.apiKey).toBe("[redacted]");
    expect(out.nested.Authorization).toBe("[redacted]");
    expect(out.nested.list[0]).toBe("pay [card]");
    expect(out.nested.list[1]).toBe("order 1234 5678 9012 3456"); // fails the Luhn check, not a card
    expect(out.iban).toBe("[iban]");
    expect(out.text).toBe("send to [iban] now");
    expect(out.amount).toBe(10);
  });
});
