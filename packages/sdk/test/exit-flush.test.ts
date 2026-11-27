import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const fixture = fileURLToPath(new URL("./fixtures/stdio-server.ts", import.meta.url));

async function fakeCollector() {
  const events: any[] = [];
  const http = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      events.push(...JSON.parse(body).events);
      res.writeHead(202).end("{}");
    });
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return { http, events, url: `http://127.0.0.1:${(http.address() as AddressInfo).port}` };
}

async function callAndCloseAtOnce(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", fixture],
    env: { ...(process.env as Record<string, string>), ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "exit-test", version: "1" });
  await client.connect(transport);
  for (let i = 0; i < 3; i++) await client.callTool({ name: "ping", arguments: {} });
  const started = Date.now();
  await client.close();
  return Date.now() - started;
}

async function until(check: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
}

describe("flush on process exit (real stdio child process)", () => {
  let http: HttpServer | undefined;
  afterEach(() => http?.close());

  it("delivers every event when the client closes right after its calls", async () => {
    const col = await fakeCollector();
    http = col.http;
    await callAndCloseAtOnce({ AGENTTRAIL_ENDPOINT: col.url });
    await until(() => col.events.length >= 3, 3000);
    expect(col.events.map((e) => e.tool)).toEqual(["ping", "ping", "ping"]);
  }, 20_000);

  it("delivers them from a server that stays alive after stdin ends, before the client has to kill it", async () => {
    const col = await fakeCollector();
    http = col.http;
    await callAndCloseAtOnce({ AGENTTRAIL_ENDPOINT: col.url, KEEP_ALIVE: "1" });
    expect(col.events).toHaveLength(3);
  }, 20_000);

  it("does not hold exit more than about 2 s when the collector is down", async () => {
    const col = await fakeCollector();
    await new Promise((r) => col.http.close(r));
    const took = await callAndCloseAtOnce({ AGENTTRAIL_ENDPOINT: col.url });
    expect(took).toBeLessThan(4000);
  }, 20_000);
});
