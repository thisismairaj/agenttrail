import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it } from "vitest";
import { runAdmin, UsageError } from "../src/admin.js";
import { createApp } from "../src/app.js";
import { liteDb, migrate, type Db } from "../src/db.js";
import { applyRetention, createProject } from "../src/store.js";

let db: Db;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  db = await liteDb();
  await migrate(db);
  app = createApp(db);
});

const ev = (ts = new Date().toISOString()) => ({ id: randomUUID(), ts, tool: "refund", status: "ok", duration_ms: 3, args: {} });
const post = (key: string, events = [ev()]) =>
  app.request("/v1/events", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ events }),
  });
const keyIn = (out: string) => /at_[A-Za-z0-9_-]+/.exec(out)![0];
const idIn = (out: string) => /id:\s+(\S+)/.exec(out)![1];

async function login(key: string) {
  const res = await app.request("/login", { method: "POST", body: new URLSearchParams({ key }) });
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  return () => app.request("/", { headers: { cookie } });
}

describe("admin CLI", () => {
  it("project create prints a working API key once", async () => {
    const out = await runAdmin(db, ["project", "create", "Payments", "ops"]);
    expect(out).toContain('Created project "Payments ops"');
    expect((await post(keyIn(out))).status).toBe(202);
  });

  it("project list shows id, name, created, event count and last event", async () => {
    const a = await runAdmin(db, ["project", "create", "Alpha"]);
    await runAdmin(db, ["project", "create", "Beta"]);
    const last = "2026-11-20T10:00:00.000Z";
    await post(keyIn(a), [ev("2026-11-19T10:00:00.000Z"), ev(last)]);
    const lines = (await runAdmin(db, ["project", "list"])).split("\n");
    expect(lines[0].split(/\s{2,}/)).toEqual(["ID", "NAME", "CREATED", "EVENTS", "LAST EVENT", "RETENTION"]);
    const alpha = lines.find((l) => l.includes("Alpha"))!.split(/\s{2,}/);
    expect(alpha[0]).toBe(idIn(a));
    expect(alpha.slice(3)).toEqual(["2", last, "off"]);
    expect(lines.find((l) => l.includes("Beta"))!.split(/\s{2,}/).slice(3)).toEqual(["0", "-", "off"]);
  });

  it("key rotate gives a new key, the old one stops working and dashboard logins end", async () => {
    const created = await runAdmin(db, ["project", "create", "Rotating"]);
    const oldKey = keyIn(created);
    const dashboard = await login(oldKey);
    expect((await dashboard()).status).toBe(200);

    const newKey = keyIn(await runAdmin(db, ["key", "rotate", idIn(created)]));
    expect(newKey).not.toBe(oldKey);
    expect((await post(oldKey)).status).toBe(401);
    expect((await post(newKey)).status).toBe(202);
    expect((await dashboard()).headers.get("location")).toBe("/login");
  });

  it("key rotate leaves other projects alone", async () => {
    const other = await createProject(db, "Other");
    const otherDashboard = await login(other.apiKey);
    const created = await runAdmin(db, ["project", "create", "Rotating"]);
    await runAdmin(db, ["key", "rotate", idIn(created)]);
    expect((await post(other.apiKey)).status).toBe(202);
    expect((await otherDashboard()).status).toBe(200);
  });

  it("project retention sets days that the retention sweep then applies, and off switches it off", async () => {
    const created = await runAdmin(db, ["project", "create", "Keep"]);
    const id = idIn(created);
    await post(keyIn(created), [ev("2020-01-01T00:00:00.000Z"), ev()]);
    expect(await runAdmin(db, ["project", "retention", id, "30"])).toContain("30 days");
    expect((await applyRetention(db, id)).deleted).toBe(1);
    expect(await runAdmin(db, ["project", "list"])).toContain("30 days");
    await runAdmin(db, ["project", "retention", id, "off"]);
    expect(await runAdmin(db, ["project", "list"])).toMatch(/Keep.*off$/m);
  });

  it("refuses bad input with a usage error", async () => {
    const { project } = await createProject(db, "P");
    for (const args of [
      [],
      ["project"],
      ["project", "create"],
      ["key", "rotate"],
      ["key", "rotate", "no-such-id"],
      ["project", "retention", project.id, "0"],
      ["project", "retention", project.id, "1.5"],
      ["project", "retention", project.id, "forever"],
      ["project", "retention", "no-such-id", "30"],
    ]) {
      await expect(runAdmin(db, args), args.join(" ")).rejects.toBeInstanceOf(UsageError);
    }
  });
});

describe("admin CLI as a process", () => {
  it("runs against PGLITE_DIR, exits 1 with usage on bad input", async () => {
    const run = promisify(execFile);
    const admin = fileURLToPath(new URL("../src/admin.ts", import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), "agenttrail-admin-"));
    const env = { ...process.env, PGLITE_DIR: dir, DATABASE_URL: "" };
    try {
      const created = await run(process.execPath, ["--import", "tsx", admin, "project", "create", "CLI"], { env });
      expect(created.stdout).toContain('Created project "CLI"');
      const listed = await run(process.execPath, ["--import", "tsx", admin, "project", "list"], { env });
      expect(listed.stdout).toContain("CLI");
      const bad = await run(process.execPath, ["--import", "tsx", admin, "nope"], { env }).catch((e) => e);
      expect(bad.code).toBe(1);
      expect(bad.stderr).toContain("usage:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
