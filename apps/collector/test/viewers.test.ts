import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { liteDb, migrate, type Db } from "../src/db.js";
import { createProject } from "../src/store.js";
import { runAdmin } from "../src/admin.js";

let db: Db;
let app: ReturnType<typeof createApp>;
let apiKey: string;
let projectId: string;

const ev = () => ({ id: randomUUID(), ts: new Date().toISOString(), tool: "issue_refund", args: { amount: 1 }, status: "ok", duration_ms: 3 });
const viewerKeyFrom = (out: string) => out.match(/atv_[A-Za-z0-9_-]+/)![0];
const login = async (key: string) => {
  const res = await app.request("/login", { method: "POST", body: new URLSearchParams({ key }) });
  return { status: res.status, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
};

beforeEach(async () => {
  db = await liteDb();
  await migrate(db);
  const made = await createProject(db, "Bank ops");
  apiKey = made.apiKey;
  projectId = made.project.id;
  app = createApp(db);
  await app.request("/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ events: [ev(), ev()] }),
  });
});

describe("read-only viewer keys", () => {
  it("open the dashboard and read endpoints, but cannot send events or change settings", async () => {
    const vkey = viewerKeyFrom(await runAdmin(db, ["viewer", "add", projectId, "Auditor", "Sara"]));

    const { status, cookie } = await login(vkey);
    expect(status).toBe(302);
    expect((await app.request("/", { headers: { cookie } })).status).toBe(200);
    expect((await app.request("/audit", { headers: { cookie } })).status).toBe(200);

    for (const path of ["/v1/verify", "/v1/head", "/v1/export"]) {
      expect((await app.request(path, { headers: { authorization: `Bearer ${vkey}` } })).status).toBe(200);
    }
    const send = await app.request("/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${vkey}` },
      body: JSON.stringify({ events: [ev()] }),
    });
    expect(send.status).toBe(401);

    const change = await app.request("/alerts/retention", { method: "POST", headers: { cookie }, body: new URLSearchParams({ retention_days: "1" }) });
    expect(change.status).toBe(403);
    const rule = await app.request("/alerts/rules", { method: "POST", headers: { cookie }, body: new URLSearchParams({ name: "x", kind: "tool", tool_pattern: "*" }) });
    expect(rule.status).toBe(403);
    const [p] = await db.query("SELECT retention_days FROM projects WHERE id = $1", [projectId]);
    expect(p.retention_days).toBeNull();
    expect(await db.query("SELECT 1 FROM alert_rules")).toHaveLength(0);

    // the owner's login still changes settings
    const owner = await login(apiKey);
    expect((await app.request("/alerts/retention", { method: "POST", headers: { cookie: owner.cookie }, body: new URLSearchParams({ retention_days: "30" }) })).status).toBe(302);
  });

  it("revoking a viewer key ends its logins and leaves the owner's", async () => {
    const out = await runAdmin(db, ["viewer", "add", projectId, "Auditor"]);
    const vkey = viewerKeyFrom(out);
    const viewerId = out.match(/id ([0-9a-f-]{36})/)![1];
    expect(await runAdmin(db, ["viewer", "list", projectId])).toContain("Auditor");
    const viewerLogin = await login(vkey);
    const ownerLogin = await login(apiKey);
    await runAdmin(db, ["viewer", "revoke", viewerId]);
    expect((await app.request("/", { headers: { cookie: viewerLogin.cookie } })).status).toBe(302);
    expect((await app.request("/", { headers: { cookie: ownerLogin.cookie } })).status).toBe(200);
    expect((await login(vkey)).status).toBe(401);
  });
});
