import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { liteDb, migrate, type Db } from "../src/db.js";
import { applyRetention, createProject } from "../src/store.js";
import { numberAt, toolMatches, validateRule } from "../src/alerts.js";

const ev = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  ts: new Date().toISOString(),
  session_id: "s1",
  user_id: "ops-sara",
  tool: "issue_refund",
  args: { amount: 120 },
  status: "ok",
  duration_ms: 5,
  ...over,
});

let db: Db;
let app: ReturnType<typeof createApp>;
let key: string;
let projectId: string;
let cookie: string;
const hooks: any[] = [];

const post = (events: unknown[]) =>
  app.request("/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ events }),
  });
const form = (path: string, fields: Record<string, string>) =>
  app.request(path, { method: "POST", headers: { cookie }, body: new URLSearchParams(fields) });
const verify = async () => (await app.request("/v1/verify", { headers: { authorization: `Bearer ${key}` } })).json();

beforeEach(async () => {
  db = await liteDb();
  await migrate(db);
  const made = await createProject(db, "Test");
  key = made.apiKey;
  projectId = made.project.id;
  hooks.length = 0;
  app = createApp(db, {
    post: (async (url: string, init: any) => {
      hooks.push({ url, body: JSON.parse(init.body) });
      return new Response("ok");
    }) as unknown as typeof fetch,
  });
  const login = await app.request("/login", { method: "POST", body: new URLSearchParams({ key }) });
  cookie = login.headers.get("set-cookie")!.split(";")[0];
});

describe("rule helpers", () => {
  it("matches tool patterns and reads nested numbers", () => {
    expect(toolMatches("update_*", "update_payout_iban")).toBe(true);
    expect(toolMatches("issue_refund", "issue_refund_v2")).toBe(false);
    expect(toolMatches("*", "anything")).toBe(true);
    expect(numberAt({ payment: { amount: "900.5" } }, "payment.amount")).toBe(900.5);
    expect(numberAt({ amount: "[redacted]" }, "amount")).toBe(null);
  });
  it("refuses incomplete rules", () => {
    expect(validateRule({ name: "x", kind: "amount", tool_pattern: "refund" }).problem).toMatch(/argument/);
    expect(validateRule({ name: "x", kind: "tool", tool_pattern: "a", webhook_url: "ftp://x" }).problem).toMatch(/http/);
    expect(validateRule({ name: "x", kind: "failures", tool_pattern: "a", threshold: "3" }).rule?.window_minutes).toBe(60);
  });
});

describe("alerts", () => {
  it("fires amount, tool and repeated-failure rules, stores them and calls the webhook", async () => {
    expect((await form("/alerts/rules", { name: "Large refunds", kind: "amount", tool_pattern: "issue_refund", arg_path: "amount", threshold: "500", webhook_url: "https://hooks.example.com/a" })).status).toBe(302);
    await form("/alerts/rules", { name: "Payout changes", kind: "tool", tool_pattern: "update_*" });
    await form("/alerts/rules", { name: "Refund failing", kind: "failures", tool_pattern: "issue_refund", threshold: "2", window_minutes: "60" });

    const res = await (await post([ev({ args: { amount: 120 } }), ev({ args: { amount: 900 } }), ev({ tool: "update_payout_iban", args: {} })])).json();
    expect(res).toMatchObject({ stored: 3, alerts: 2 });
    expect(hooks).toHaveLength(1);
    expect(hooks[0].url).toBe("https://hooks.example.com/a");
    expect(hooks[0].body.text).toContain("amount = 900, above the limit of 500");

    await post([ev({ status: "error", error: "limit" })]);
    await post([ev({ status: "error", error: "limit" })]);
    await post([ev({ status: "error", error: "limit" })]); // third failure: no second alert
    const page = await (await app.request("/alerts", { headers: { cookie } })).text();
    expect(page.match(/failed 2 times in 60 minutes/g)).toHaveLength(1);
    expect(page).toContain("update_payout_iban was called by ops-sara");
    expect(page).toContain("Large refunds");
  });

  it("shows a clear problem for a bad rule and lets you delete one", async () => {
    const bad = await form("/alerts/rules", { name: "x", kind: "amount", tool_pattern: "refund" });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("Name the argument to check");
    await form("/alerts/rules", { name: "Watch all", kind: "tool", tool_pattern: "*" });
    const [rule] = await db.query("SELECT id::text AS id FROM alert_rules");
    await form(`/alerts/rules/${rule.id}/delete`, {});
    expect(await db.query("SELECT 1 FROM alert_rules")).toHaveLength(0);
  });
});

describe("retention", () => {
  it("removes old events, keeps a checkpoint, and the rest still verifies", async () => {
    const old = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    await post([ev({ ts: old(40) }), ev({ ts: old(35) }), ev({ ts: old(31) })]);
    await post([ev({ ts: old(2) }), ev()]);
    expect((await form("/alerts/retention", { retention_days: "0" })).status).toBe(400);
    expect((await form("/alerts/retention", { retention_days: "30" })).status).toBe(302);
    expect(await applyRetention(db, projectId)).toEqual({ deleted: 3 });
    expect(await applyRetention(db, projectId)).toEqual({ deleted: 0 });
    expect(await verify()).toMatchObject({ ok: true, checked: 2, startsAfterSeq: 3 });
    await post([ev()]);
    expect(await verify()).toMatchObject({ ok: true, checked: 3, startsAfterSeq: 3 });
    // the export names its checkpoint, so the file re-checks offline after a retention cut
    const { verifyExport } = await import("../src/verify-file.js");
    const exported = await (await app.request("/v1/export", { headers: { authorization: `Bearer ${key}` } })).text();
    expect(JSON.parse(exported.split("\n")[0]).checkpoint).toMatchObject({ seq: 3 });
    expect(verifyExport(exported)).toMatchObject({ ok: true, checked: 3, startsAfterSeq: 3 });
    expect(verifyExport(exported, { seq: 3, hash: "f".repeat(64) })).toMatchObject({ ok: false });
    // tampering after the checkpoint is still caught
    await db.query(`UPDATE events SET args = '{"amount":1}' WHERE seq = 5`);
    expect(await verify()).toMatchObject({ ok: false, brokenAtSeq: 5 });
  });

  it("with a signing key, a checkpoint faked in the database is caught", async () => {
    const signed = createApp(db, { signingKey: "k-outside-the-db" });
    const check = async () => (await signed.request("/v1/verify", { headers: { authorization: `Bearer ${key}` } })).json();
    const old = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    await signed.request("/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ events: [ev({ ts: old(40) }), ev({ ts: old(35) }), ev(), ev()] }),
    });
    await db.query("UPDATE projects SET retention_days = 30 WHERE id = $1", [projectId]);
    expect(await applyRetention(db, projectId, "k-outside-the-db")).toEqual({ deleted: 2 });
    expect(await check()).toMatchObject({ ok: true, checked: 2, startsAfterSeq: 2 });

    // someone with database access deletes event 3 and moves the checkpoint forward to hide it
    const [e3] = await db.query("SELECT hash FROM events WHERE seq = 3");
    await db.query("DELETE FROM events WHERE seq = 3");
    await db.query("INSERT INTO chain_checkpoints (project_id, seq, hash) VALUES ($1, 3, $2)", [projectId, e3.hash]);
    expect(await check()).toMatchObject({ ok: false, reason: "retention checkpoint signature does not match" });
    // without the key the same fake goes unnoticed, which is why the key matters
    expect(await verify()).toMatchObject({ ok: true });
  });
});

describe("chain status for page headers", () => {
  it("reuses a recent full check until new events arrive", async () => {
    const { chainStatus } = await import("../src/store.js");
    await post([ev(), ev()]);
    const first = await chainStatus(db, projectId);
    expect(first).toMatchObject({ ok: true, checked: 2 });
    await db.query(`UPDATE events SET args = '{"amount":1}' WHERE seq = 2`);
    expect(await chainStatus(db, projectId)).toMatchObject({ ok: true, checkedAt: first.checkedAt }); // cached
    await post([ev()]);
    expect(await chainStatus(db, projectId)).toMatchObject({ ok: false, brokenAtSeq: 2 }); // head moved: re-checked
  });
});
