import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Db } from "./db.js";
import {
  chainHead, chainStatus, createSession, endSession, eventsInOrder, ingest, latestCheckpoint, projectByKey, projectBySession,
  sessionEvents, verify, type Project,
} from "./store.js";
import { projectByViewerKey } from "./viewers.js";
import { createRule, deleteRule, evaluate, listRules, recentAlerts, validateRule } from "./alerts.js";
import { overview } from "./stats.js";
import { emptyState, layout, loginPage, type Page, type Shell } from "./views.js";
import { overviewPage, sessionsPage } from "./views-overview.js";
import { sessionPage } from "./views-session.js";
import { auditPage } from "./views-audit.js";
import { alertsForEvents, auditEvents, callsOverTime, parseAuditFilter, previousTotals, toolNames } from "./dashboard-data.js";
import { alertsPage } from "./views-alerts.js";

const COOKIE = "at_session";
const MAX_BATCH = 500;

export interface AppOptions {
  post?: typeof fetch;
  signingKey?: string;
  /** Behind a TLS proxy: trust X-Forwarded-Proto to decide whether the login cookie is Secure. */
  trustProxy?: boolean;
}

export function createApp(db: Db, opts: AppOptions = {}) {
  const app = new Hono<{ Variables: { project: Project } }>();

  const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "");

  // ---- ingest and machine API (Bearer key) ----
  app.post("/v1/events", async (c) => {
    const project = await projectByKey(db, bearer(c));
    if (!project) return c.json({ error: "unknown API key" }, 401);
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "body must be JSON" }, 400);
    }
    const events = Array.isArray(body?.events) ? body.events : null;
    if (!events) return c.json({ error: "expected { events: [...] }" }, 400);
    if (events.length > MAX_BATCH) return c.json({ error: `at most ${MAX_BATCH} events per batch` }, 413);
    const { storedEvents, ...result } = await ingest(db, project.id, events, opts.signingKey);
    const fired = await evaluate(db, project.id, storedEvents, opts.post);
    return c.json({ ...result, alerts: fired.length }, 202);
  });

  // dashboard and export accept the cookie or a Bearer key
  // read endpoints: the project's API key, a read-only viewer key, or a dashboard login
  const viewer = async (c: Context) =>
    (await projectByKey(db, bearer(c))) ?? (await projectByViewerKey(db, bearer(c))) ?? (await projectBySession(db, getCookie(c, COOKIE)));

  app.get("/v1/head", async (c) => {
    const project = await viewer(c);
    if (!project) return c.json({ error: "unknown API key" }, 401);
    return c.json(await chainHead(db, project.id));
  });

  app.get("/v1/verify", async (c) => {
    const project = await viewer(c);
    if (!project) return c.json({ error: "unknown API key" }, 401);
    return c.json(await verify(db, project.id, opts.signingKey));
  });

  app.get("/v1/export", async (c) => {
    const project = await viewer(c);
    if (!project) return c.json({ error: "unknown API key" }, 401);
    const lines: string[] = [];
    // after a retention cut the file starts mid-chain, so its first line names the link it starts from
    const cp = await latestCheckpoint(db, project.id);
    if (cp) lines.push(JSON.stringify({ checkpoint: cp }));
    for await (const e of eventsInOrder(db, project.id)) lines.push(JSON.stringify({ ...e, seq: Number(e.seq) }));
    c.header("content-type", "application/x-ndjson");
    c.header("content-disposition", `attachment; filename="agenttrail-${project.id}.jsonl"`);
    return c.body(lines.join("\n") + (lines.length ? "\n" : ""));
  });

  app.get("/health", (c) => c.json({ ok: true }));

  // ---- dashboard (cookie) ----
  app.get("/login", (c) => c.html(loginPage()));
  app.post("/login", async (c) => {
    const form = await c.req.parseBody();
    const key = String(form.key ?? "");
    const admin = await projectByKey(db, key);
    const readOnly = admin ? null : await projectByViewerKey(db, key);
    const project = admin ?? readOnly;
    if (!project) return c.html(loginPage("That key does not match a project."), 401);
    const forwarded = opts.trustProxy ? c.req.header("x-forwarded-proto")?.split(",")[0].trim() : undefined;
    const proto = forwarded || new URL(c.req.url).protocol.replace(":", "");
    const { token, maxAge } = await createSession(db, project.id, admin ? "admin" : "viewer", readOnly?.viewerId ?? null);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Strict", secure: proto === "https", path: "/", maxAge });
    return c.redirect("/");
  });
  app.get("/logout", async (c) => {
    await endSession(db, getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: "/" });
    return c.redirect("/login");
  });

  app.use("/", async (c, next) => gate(c, next));
  app.use("/sessions", async (c, next) => gate(c, next));
  app.use("/sessions/*", async (c, next) => gate(c, next));
  app.use("/audit", async (c, next) => gate(c, next));
  app.use("/alerts", async (c, next) => gate(c, next));
  app.use("/alerts/*", async (c, next) => gate(c, next));
  async function gate(c: Context, next: () => Promise<void>) {
    const project = await projectBySession(db, getCookie(c, COOKIE));
    if (!project) return c.redirect("/login");
    // viewer logins can read every page but change nothing
    if (c.req.method !== "GET" && project.role !== "admin") {
      return c.html(layout("Read-only", "<p>This login is read-only. Ask the project owner to make this change.</p>"), 403);
    }
    c.set("project", project);
    await next();
  }
  // every dashboard page shows the chain status; chainStatus() re-checks at most every 5 minutes or on new events
  const shell = async (c: Context, page: Page): Promise<Shell> => {
    const p = c.get("project");
    return { project: p.name, page, chain: await chainStatus(db, p.id, opts.signingKey) };
  };
  const rangeDays = (c: Context) => Math.min(Math.max(Number(c.req.query("days")) || 7, 1), 90);

  app.get("/", async (c) => {
    const p = c.get("project");
    const days = rangeDays(c);
    const [s, o, series, prev] = await Promise.all([
      shell(c, "overview"),
      overview(db, p.id, days),
      callsOverTime(db, p.id, days),
      previousTotals(db, p.id, days),
    ]);
    return c.html(overviewPage(s, o, series, prev));
  });
  app.get("/sessions", async (c) => {
    const p = c.get("project");
    const days = rangeDays(c);
    return c.html(sessionsPage(await shell(c, "sessions"), await overview(db, p.id, days)));
  });
  app.get("/sessions/:id", async (c) => {
    const p = c.get("project");
    const events = await sessionEvents(db, p.id, c.req.param("id"));
    const s = await shell(c, "sessions");
    if (!events.length) return c.html(layout("Session not found", emptyState("No events in this session.", "It may be older than the retention setting."), s), 404);
    const alerts = await alertsForEvents(db, p.id, events.map((e: any) => Number(e.seq)));
    return c.html(sessionPage(s, c.req.param("id"), events, alerts));
  });
  app.get("/audit", async (c) => {
    const p = c.get("project");
    const filter = parseAuditFilter({ tool: c.req.query("tool"), status: c.req.query("status") });
    const [v, events, head, tools] = await Promise.all([
      verify(db, p.id, opts.signingKey),
      auditEvents(db, p.id, filter),
      chainHead(db, p.id),
      toolNames(db, p.id),
    ]);
    const checkedAt = new Date().toISOString();
    return c.html(auditPage({ project: p.name, page: "audit", chain: { ...v, checkedAt } }, events, head, filter, tools));
  });

  const showAlerts = async (c: Context, problem?: string, status: 200 | 400 = 200) => {
    const p = c.get("project");
    const [{ retention_days }] = await db.query("SELECT retention_days FROM projects WHERE id = $1", [p.id]);
    return c.html(alertsPage(await shell(c, "alerts"), await listRules(db, p.id), await recentAlerts(db, p.id), retention_days, problem), status);
  };
  app.get("/alerts", (c) => showAlerts(c));
  app.post("/alerts/rules", async (c) => {
    const { rule, problem } = validateRule((await c.req.parseBody()) as Record<string, unknown>);
    if (!rule) return showAlerts(c, problem, 400);
    await createRule(db, c.get("project").id, rule);
    return c.redirect("/alerts");
  });
  app.post("/alerts/rules/:id/delete", async (c) => {
    await deleteRule(db, c.get("project").id, c.req.param("id"));
    return c.redirect("/alerts");
  });
  app.post("/alerts/retention", async (c) => {
    const raw = String((await c.req.parseBody()).retention_days ?? "").trim();
    const days = raw === "" ? null : Math.round(Number(raw));
    if (days !== null && !(days >= 1 && days <= 3650)) return showAlerts(c, "Keep records for 1 to 3,650 days, or leave it empty to keep everything.", 400);
    await db.query("UPDATE projects SET retention_days = $2 WHERE id = $1", [c.get("project").id, days]);
    return c.redirect("/alerts");
  });

  return app;
}
