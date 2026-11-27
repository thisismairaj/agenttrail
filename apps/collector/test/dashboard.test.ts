import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { callsOverTime, parseAuditFilter } from "../src/dashboard-data.js";
import { liteDb, migrate, type Db } from "../src/db.js";
import { overview } from "../src/stats.js";
import { createProject } from "../src/store.js";

const HOUR = 3_600_000;
const ev = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  ts: new Date().toISOString(),
  session_id: "s1",
  user_id: "ops-sara",
  client_name: "claude-desktop",
  client_version: "1.0",
  server_name: "payments-ops",
  server_version: "0.4.1",
  tool: "issue_refund",
  args: { amount: 60 },
  status: "ok",
  error: null,
  duration_ms: 20,
  ...over,
});

let db: Db;
let app: ReturnType<typeof createApp>;
let key: string;
let projectId: string;
let cookie: string;

const post = (events: unknown[]) =>
  app.request("/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ events }),
  });
const page = async (path: string) => {
  const res = await app.request(path, { headers: { cookie } });
  expect(res.status).toBe(200);
  return res.text();
};
const auditRows = (html: string) => [...html.matchAll(/<td data-l="Tool"[^>]*><code>([^<]*)<\/code><\/td><td data-l="Result"[^>]*><span class="(ok|err)">/g)].map((m) => `${m[1]}:${m[2]}`);

beforeEach(async () => {
  db = await liteDb();
  await migrate(db);
  const created = await createProject(db, "Test");
  key = created.apiKey;
  projectId = created.project.id;
  app = createApp(db);
  const login = await app.request("/login", { method: "POST", body: new URLSearchParams({ key }) });
  cookie = login.headers.get("set-cookie")!.split(";")[0];
});

describe("audit filter", () => {
  it("filters by tool and by result, and keeps the chosen values in the form", async () => {
    await post([ev(), ev({ status: "error", error: "needs a second approver" }), ev({ tool: "lookup_customer", args: { email: "[email]" } })]);
    expect(auditRows(await page("/audit"))).toHaveLength(3);
    expect(auditRows(await page("/audit?tool=issue_refund"))).toEqual(["issue_refund:err", "issue_refund:ok"]);
    const both = await page("/audit?tool=issue_refund&status=error");
    expect(auditRows(both)).toEqual(["issue_refund:err"]);
    expect(both).toContain('<option value="issue_refund" selected>');
    expect(both).toContain('<option value="error" selected>');
    expect(auditRows(await page("/audit?status=ok"))).toEqual(["lookup_customer:ok", "issue_refund:ok"]);
    expect(await page("/audit?tool=nope")).toContain("No events match this filter.");
  });

  it("drops a status other than ok or error instead of passing it to SQL", async () => {
    expect(parseAuditFilter({ status: "error' OR '1'='1" })).toEqual({ tool: undefined, status: undefined });
    expect(parseAuditFilter({ status: "ERROR", tool: "  " })).toEqual({ tool: undefined, status: undefined });
    await post([ev(), ev({ status: "error", error: "x" })]);
    expect(auditRows(await page("/audit?status=error'%20OR%20'1'='1"))).toHaveLength(2);
  });

  it("escapes tool names in the dropdown, the rows and the chosen filter", async () => {
    const evil = `<img src=x onerror=alert(1)>`;
    await post([ev({ tool: evil })]);
    const html = await page(`/audit?tool=${encodeURIComponent(evil)}`);
    expect(html).not.toContain(evil);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("shows the chain head with its full hash and a copy button", async () => {
    await post([ev(), ev()]);
    const head = await (await app.request("/v1/head", { headers: { authorization: `Bearer ${key}` } })).json();
    const html = await page("/audit");
    expect(html).toContain(`#${head.seq}</b>`);
    expect(html).toContain(head.hash);
    expect(html).toContain(`data-copy="{&quot;seq&quot;:${head.seq},&quot;hash&quot;:&quot;${head.hash}&quot;}"`);
  });
});

describe("overview", () => {
  it("draws one bar per hour for 24 h and per day otherwise, over the same window as the totals", async () => {
    const now = Date.now();
    await post([
      ev({ ts: new Date(now - 2 * HOUR).toISOString() }),
      ev({ ts: new Date(now - 3 * 24 * HOUR).toISOString(), status: "error", error: "x" }),
      ev({ ts: new Date(now - 40 * 24 * HOUR).toISOString() }),
    ]);
    for (const days of [1, 7, 30]) {
      const s = await callsOverTime(db, projectId, days);
      const totals = (await overview(db, projectId, days)).totals;
      expect(s.unit).toBe(days === 1 ? "hour" : "day");
      expect(s.buckets.length).toBe(days === 1 ? 25 : days + 1);
      expect(s.buckets.reduce((n, b) => n + b.calls, 0)).toBe(totals.calls);
      expect(s.buckets.reduce((n, b) => n + b.errors, 0)).toBe(totals.errors);
    }
    const html = await page("/?days=30");
    expect(html).toContain('<a href="/?days=30" class="on" aria-current="true">30 d</a>');
    expect(html).toContain('<div class="chart">');
    expect(html).toMatch(/<title>[^<]*UTC: 1 calls, 1 failed<\/title>/);
    expect(html).toContain("last 30 days");
    expect(await page("/?days=1")).toContain("last 24 hours");
  });
});

describe("session page", () => {
  it("shows a header card and marks the events that fired an alert", async () => {
    await app.request("/alerts/rules", {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ name: "Refunds <b>", kind: "tool", tool_pattern: "issue_refund" }),
    });
    const t0 = Date.now() - 10_000;
    await post([
      ev({ tool: "lookup_customer", ts: new Date(t0).toISOString(), duration_ms: 50 }),
      ev({ ts: new Date(t0 + 4_000).toISOString(), status: "error", error: "limit", duration_ms: 1_000 }),
    ]);
    const html = await page("/sessions/s1");
    expect(html).toContain("<dt>User</dt><dd>ops-sara</dd>");
    expect(html).toContain("<dt>Client</dt><dd>claude-desktop 1.0</dd>");
    expect(html).toContain("<dt>Server</dt><dd>payments-ops 0.4.1</dd>");
    expect(html).toContain("<dt>Calls</dt><dd>2</dd>");
    expect(html).toContain("<dt>Failed</dt><dd>1 (50.0%)</dd>");
    expect(html).toContain("<dt>Duration</dt><dd>5.0 s</dd>");
    expect(html.match(/<li class="e a">/g)).toHaveLength(1);
    expect(html.match(/<li>/g)).toHaveLength(1);
    expect(html).toContain("Alert: Refunds &lt;b&gt;");
    expect(html).not.toContain("Refunds <b>");
  });
});

describe("every page", () => {
  it("shows the chain status pill, and a broken chain once new events arrive", async () => {
    expect(await page("/")).toContain("No events yet");
    await post([ev(), ev()]);
    for (const path of ["/", "/sessions", "/sessions/s1", "/audit", "/alerts"]) {
      const html = await page(path);
      expect(html).toContain('class="status s-ok" href="/audit">Chain intact, 2 events</a>');
      expect(html).toMatch(/checked \d\d:\d\d:\d\d UTC/);
    }
    await db.query("UPDATE events SET args = '{\"amount\": 1}' WHERE project_id = $1 AND seq = 1", [projectId]);
    await post([ev()]);
    expect(await page("/sessions")).toContain('class="status s-bad" href="/audit">Broken at #1</a>');
  });

  it("lists sessions with their user and a link to each", async () => {
    await post([ev(), ev({ session_id: "s2", user_id: "support-omar" })]);
    const html = await page("/sessions?days=30");
    expect(html).toContain('href="/sessions/s2"');
    expect(html).toContain("support-omar");
    expect(html).toContain('<a href="/sessions?days=30" class="on" aria-current="true">30 d</a>');
  });
});

describe("failure trend styling", () => {
  it("uses its own classes, not the banner's .bad/.good (which paint a background)", async () => {
    const { trend } = await import("../src/views-overview.js");
    const worse = trend(9, 6, 7, true);
    expect(worse).toContain("trend-worse");
    expect(worse).not.toMatch(/class="[^"]*\bbad\b/);
    expect(trend(3, 6, 7, true)).toContain("trend-better");
  });
});
