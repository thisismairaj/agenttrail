import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { liteDb, migrate, type Db } from "../src/db.js";
import { createProject } from "../src/store.js";

const ev = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  ts: new Date().toISOString(),
  session_id: "s1",
  user_id: "u1",
  client_name: "claude-desktop",
  client_version: "1.0",
  server_name: "payments-mcp",
  server_version: "1.2.0",
  tool: "refund",
  args: { orderId: "A1", amount: 25 },
  status: "ok",
  error: null,
  duration_ms: 12,
  ...over,
});

let db: Db;
let app: ReturnType<typeof createApp>;
let key: string;

const post = (events: unknown[], k = key) =>
  app.request("/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${k}` },
    body: JSON.stringify({ events }),
  });
const get = (path: string, k = key) => app.request(path, { headers: { authorization: `Bearer ${k}` } });

beforeEach(async () => {
  db = await liteDb();
  await migrate(db);
  key = (await createProject(db, "Test")).apiKey;
  app = createApp(db);
});

describe("ingest", () => {
  it("stores events, skips duplicates, rejects bad ones and refuses unknown keys", async () => {
    const a = ev();
    const res = await post([a, ev({ tool: "fail", status: "error", error: "x" }), { id: "nope" }]);
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.stored).toBe(2);
    expect(body.rejected).toEqual([{ index: 2, problem: "id must be a UUID" }]);
    const again = await (await post([a])).json();
    expect(again).toMatchObject({ stored: 0, duplicates: 1 });
    expect((await post([ev()], "wrong")).status).toBe(401);
  });

  it("redacts again on the collector, in case an SDK sent raw data", async () => {
    await post([ev({ args: { password: "p", note: "card 4242424242424242" }, status: "error", error: "mail ali@example.com" })]);
    const lines = (await (await get("/v1/export")).text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0].args).toEqual({ password: "[redacted]", note: "card [card]" });
    expect(lines[0].error).toBe("mail [email]");
  });
});

describe("hash chain", () => {
  it("verifies, and detects an edited or deleted event", async () => {
    await post([ev(), ev(), ev()]);
    await post([ev()]);
    expect(await (await get("/v1/verify")).json()).toMatchObject({ ok: true, checked: 4 });

    await db.query(`UPDATE events SET args = '{"orderId":"A1","amount":2500}' WHERE seq = 2`);
    const edited = await (await get("/v1/verify")).json();
    expect(edited).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "event content was changed" });

    await db.query(`DELETE FROM events WHERE seq = 2`);
    expect(await (await get("/v1/verify")).json()).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "missing event" });
  });

  it("an exported file can be re-checked offline, and an edited line is caught", async () => {
    const { verifyExport } = await import("../src/verify-file.js");
    await post([ev(), ev(), ev()]);
    const text = await (await get("/v1/export")).text();
    expect(verifyExport(text)).toMatchObject({ ok: true, checked: 3 });
    const lines = text.trim().split("\n");
    const second = JSON.parse(lines[1]);
    second.args.amount = 2500;
    lines[1] = JSON.stringify(second);
    expect(verifyExport(lines.join("\n"))).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "event content was changed" });
    expect(verifyExport([lines[0], lines[2]].join("\n"))).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "missing event" });
  });

  it("catches deleting the newest events, and exposes the head to keep elsewhere", async () => {
    await post([ev(), ev(), ev()]);
    const head = await (await get("/v1/head")).json();
    expect(head.seq).toBe(3);
    expect(head.hash).toMatch(/^[0-9a-f]{64}$/);
    await db.query("DELETE FROM events WHERE seq = 3");
    expect(await (await get("/v1/verify")).json()).toMatchObject({ ok: false, brokenAtSeq: 3, reason: "the newest events are missing" });
  });

  it("with a signing key, rolling the head back to hide deleted events is caught", async () => {
    const signed = createApp(db, { signingKey: "outside-the-db" });
    const send = (events: unknown[]) =>
      signed.request("/v1/events", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ events }) });
    const check = async () => (await signed.request("/v1/verify", { headers: { authorization: `Bearer ${key}` } })).json();
    await send([ev(), ev(), ev()]);
    expect(await check()).toMatchObject({ ok: true, checked: 3 });
    const [e2] = await db.query("SELECT hash FROM events WHERE seq = 2");
    await db.query("DELETE FROM events WHERE seq = 3");
    await db.query("UPDATE chain_heads SET seq = 2, hash = $1", [e2.hash]);
    expect(await check()).toMatchObject({ ok: false, reason: "chain head signature does not match" });
  });

  it("keeps one chain across concurrent batches", async () => {
    await Promise.all(Array.from({ length: 8 }, () => post([ev(), ev()])));
    expect(await (await get("/v1/verify")).json()).toMatchObject({ ok: true, checked: 16 });
  });
});

describe("dashboard", () => {
  it("needs a login, then shows tools, sessions, failures and the audit page", async () => {
    await post([ev(), ev({ tool: "lookup_order", duration_ms: 40 }), ev({ tool: "refund", status: "error", error: "limit <b>exceeded</b>" })]);
    expect((await app.request("/")).status).toBe(302);
    const login = await app.request("/login", { method: "POST", body: new URLSearchParams({ key }) });
    expect(login.status).toBe(302);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    expect(login.headers.get("set-cookie")).toContain("HttpOnly");
    const home = await (await app.request("/", { headers: { cookie } })).text();
    expect(home).toContain("lookup_order");
    expect(home).toContain("limit &lt;b&gt;exceeded&lt;/b&gt;");
    expect(home).not.toContain("<b>exceeded</b>");
    const session = await app.request("/sessions/s1", { headers: { cookie } });
    expect(await session.text()).toContain("payments-mcp");
    const audit = await (await app.request("/audit", { headers: { cookie } })).text();
    expect(audit).toContain("Chain intact: all 3 events");
    expect((await app.request("/login", { method: "POST", body: new URLSearchParams({ key: "bad" }) })).status).toBe(401);
    expect(cookie).not.toContain(key); // the cookie carries a session token, never the API key
    await app.request("/logout", { headers: { cookie } });
    expect((await app.request("/", { headers: { cookie } })).status).toBe(302);
  });

  it("marks the login cookie Secure behind a TLS proxy only when told to trust it", async () => {
    const login = (a: ReturnType<typeof createApp>) =>
      a.request("/login", { method: "POST", headers: { "x-forwarded-proto": "https" }, body: new URLSearchParams({ key }) });
    expect((await login(createApp(db, { trustProxy: true }))).headers.get("set-cookie")).toContain("Secure");
    expect((await login(app)).headers.get("set-cookie")).not.toContain("Secure");
  });
});
