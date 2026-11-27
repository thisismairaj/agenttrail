// Admin CLI for the collector. Uses DATABASE_URL, or PGLITE_DIR (default ./.pgdata), like server.ts.
//   npx tsx apps/collector/src/admin.ts project create "<name>"
//   npx tsx apps/collector/src/admin.ts project list
//   npx tsx apps/collector/src/admin.ts key rotate <projectId>
//   npx tsx apps/collector/src/admin.ts project retention <projectId> <days|off>
import { pathToFileURL } from "node:url";
import { liteDb, migrate, pgDb, type Db } from "./db.js";
import { listProjects, rotateKey, setRetention } from "./projects.js";
import { createProject } from "./store.js";
import { createViewerKey, listViewerKeys, revokeViewerKey } from "./viewers.js";

export const USAGE = `usage:
  admin.ts project create "<name>"                 new project; prints its API key once
  admin.ts project list                            id, name, created, events, last event, retention
  admin.ts key rotate <projectId>                  new API key; the old one and all dashboard logins stop working
  admin.ts project retention <projectId> <days|off> keep events this many days (applied hourly by the server)
  admin.ts viewer add <projectId> "<label>"        read-only dashboard key; prints it once
  admin.ts viewer list <projectId>                 id, label, created
  admin.ts viewer revoke <viewerId>                the key and its dashboard logins stop working`;

const MAX_RETENTION_DAYS = 36_500;

export class UsageError extends Error {}

function table(rows: string[][]): string {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

/** Runs one command and returns what it prints. Throws UsageError for bad input. */
export async function runAdmin(db: Db, args: string[]): Promise<string> {
  const [group, command, ...rest] = args;
  const cmd = `${group ?? ""} ${command ?? ""}`;

  if (cmd === "project create") {
    const name = rest.join(" ").trim();
    if (!name) throw new UsageError("project create needs a name");
    const { project, apiKey } = await createProject(db, name.slice(0, 200));
    return [`Created project "${project.name}"`, `id:      ${project.id}`, `API key: ${apiKey}`, "The key is shown only this once."].join("\n");
  }

  if (cmd === "project list") {
    const projects = await listProjects(db);
    if (!projects.length) return "No projects yet.";
    return table([
      ["ID", "NAME", "CREATED", "EVENTS", "LAST EVENT", "RETENTION"],
      ...projects.map((p) => [
        p.id,
        p.name,
        p.createdAt,
        String(p.events),
        p.lastEventAt ?? "-",
        p.retentionDays == null ? "off" : `${p.retentionDays} days`,
      ]),
    ]);
  }

  if (cmd === "key rotate") {
    const [projectId] = rest;
    if (!projectId) throw new UsageError("key rotate needs a project id");
    const key = await rotateKey(db, projectId);
    if (!key) throw new UsageError(`no project with id ${projectId}`);
    return [`New API key: ${key}`, "The key is shown only this once. The old key and all dashboard logins for this project no longer work."].join("\n");
  }

  if (cmd === "project retention") {
    const [projectId, value] = rest;
    if (!projectId || !value) throw new UsageError("project retention needs a project id and a number of days or off");
    let days: number | null = null;
    if (value !== "off") {
      days = Number(value);
      if (!Number.isInteger(days) || days < 1 || days > MAX_RETENTION_DAYS) {
        throw new UsageError(`retention must be a whole number of days from 1 to ${MAX_RETENTION_DAYS}, or off`);
      }
    }
    if (!(await setRetention(db, projectId, days))) throw new UsageError(`no project with id ${projectId}`);
    return days == null
      ? "Retention is off: events are kept until you delete them."
      : `Retention set to ${days} days. The running collector removes older events within the hour.`;
  }

  if (cmd === "viewer add") {
    const [projectId, ...labelParts] = rest;
    const label = labelParts.join(" ").trim();
    if (!projectId || !label) throw new UsageError("viewer add needs a project id and a label");
    const made = await createViewerKey(db, projectId, label);
    if (!made) throw new UsageError(`no project with id ${projectId}`);
    return [`Viewer key for "${label}" (id ${made.id}): ${made.key}`, "Read-only: it opens the dashboard and the verify, export and head endpoints. Shown only this once."].join("\n");
  }

  if (cmd === "viewer list") {
    const [projectId] = rest;
    if (!projectId) throw new UsageError("viewer list needs a project id");
    const keys = await listViewerKeys(db, projectId);
    if (!keys.length) return "No viewer keys for this project.";
    return table([["ID", "LABEL", "CREATED"], ...keys.map((k) => [k.id, k.label, k.createdAt])]);
  }

  if (cmd === "viewer revoke") {
    const [viewerId] = rest;
    if (!viewerId || !/^[0-9a-f-]{36}$/i.test(viewerId)) throw new UsageError("viewer revoke needs a viewer id");
    if (!(await revokeViewerKey(db, viewerId))) throw new UsageError(`no viewer key with id ${viewerId}`);
    return "Viewer key revoked; its dashboard logins have ended.";
  }

  throw new UsageError(args.length ? `unknown command: ${args.join(" ")}` : "no command given");
}

async function main() {
  const db = process.env.DATABASE_URL ? await pgDb(process.env.DATABASE_URL) : await liteDb(process.env.PGLITE_DIR ?? "./.pgdata");
  try {
    await migrate(db);
    console.log(await runAdmin(db, process.argv.slice(2)));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n\n${USAGE}`);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
