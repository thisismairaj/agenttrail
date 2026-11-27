// Project administration for the admin CLI: list, rotate a key, set retention.
import { randomBytes } from "node:crypto";
import type { Db } from "./db.js";
import { sha256 } from "./store.js";

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  events: number;
  lastEventAt: string | null;
  retentionDays: number | null;
}

export const newApiKey = () => `at_${randomBytes(24).toString("base64url")}`;

export async function listProjects(db: Db): Promise<ProjectSummary[]> {
  const rows = await db.query(
    `SELECT p.id, p.name, p.created_at, p.retention_days, count(e.seq)::int AS events, max(e.ts) AS last_event_at
       FROM projects p LEFT JOIN events e ON e.project_id = p.id
      GROUP BY p.id ORDER BY p.created_at, p.id`,
  );
  const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: iso(r.created_at)!,
    events: Number(r.events),
    lastEventAt: iso(r.last_event_at),
    retentionDays: r.retention_days == null ? null : Number(r.retention_days),
  }));
}

/** Gives the project a new API key; the old key stops working and every dashboard login for it ends. */
export async function rotateKey(db: Db, projectId: string): Promise<string | null> {
  const key = newApiKey();
  const found = await db.tx(async (t) => {
    const updated = await t.query("UPDATE projects SET api_key_hash = $2 WHERE id = $1 RETURNING id", [projectId, sha256(key)]);
    if (!updated.length) return false;
    await t.query("DELETE FROM dashboard_sessions WHERE project_id = $1", [projectId]);
    return true;
  });
  return found ? key : null;
}

/** days = null switches retention off. Returns false when there is no such project. */
export async function setRetention(db: Db, projectId: string, days: number | null): Promise<boolean> {
  const rows = await db.query("UPDATE projects SET retention_days = $2 WHERE id = $1 RETURNING id", [projectId, days]);
  return rows.length > 0;
}
