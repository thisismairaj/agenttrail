// Read-only dashboard keys: a viewer can open the dashboard and read verify/export/head, but cannot send events
// or change alert rules and retention. The project's API key stays with the MCP server.
import { randomBytes, randomUUID } from "node:crypto";
import type { Db } from "./db.js";
import { sha256, type Project } from "./store.js";

export type Role = "admin" | "viewer";

export interface ViewerKey {
  id: string;
  label: string;
  createdAt: string;
}

export async function createViewerKey(db: Db, projectId: string, label: string): Promise<{ id: string; key: string } | null> {
  const [p] = await db.query("SELECT 1 FROM projects WHERE id = $1", [projectId]);
  if (!p) return null;
  const key = `atv_${randomBytes(24).toString("base64url")}`;
  const id = randomUUID();
  await db.query("INSERT INTO viewer_keys (id, project_id, label, key_hash) VALUES ($1, $2, $3, $4)", [
    id, projectId, label.slice(0, 120), sha256(key),
  ]);
  return { id, key };
}

export async function projectByViewerKey(db: Db, key: string | undefined | null): Promise<(Project & { viewerId: string }) | null> {
  if (!key) return null;
  const rows = await db.query(
    `SELECT p.id, p.name, v.id::text AS "viewerId" FROM viewer_keys v JOIN projects p ON p.id = v.project_id WHERE v.key_hash = $1`,
    [sha256(key)],
  );
  return (rows[0] as Project & { viewerId: string }) ?? null;
}

export async function listViewerKeys(db: Db, projectId: string): Promise<ViewerKey[]> {
  const rows = await db.query(
    "SELECT id::text AS id, label, created_at FROM viewer_keys WHERE project_id = $1 ORDER BY created_at",
    [projectId],
  );
  return rows.map((r: any) => ({ id: r.id, label: r.label, createdAt: new Date(r.created_at).toISOString() }));
}

/** Deletes the key and ends every dashboard login made with it. */
export async function revokeViewerKey(db: Db, viewerId: string): Promise<boolean> {
  return db.tx(async (t) => {
    await t.query("DELETE FROM dashboard_sessions WHERE viewer_id = $1::uuid", [viewerId]);
    const gone = await t.query("DELETE FROM viewer_keys WHERE id = $1::uuid RETURNING id", [viewerId]);
    return gone.length > 0;
  });
}
