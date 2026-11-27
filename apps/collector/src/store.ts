import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { redact, redactString } from "@agenttrail/sdk";
import type { Db } from "./db.js";
import { GENESIS, linkHash, verifyChain, type VerifyResult } from "./chain.js";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export interface Project {
  id: string;
  name: string;
}

export async function createProject(db: Db, name: string, apiKey?: string): Promise<{ project: Project; apiKey: string }> {
  const key = apiKey ?? `at_${randomBytes(24).toString("base64url")}`;
  const id = randomUUID();
  await db.tx(async (t) => {
    await t.query("INSERT INTO projects (id, name, api_key_hash) VALUES ($1, $2, $3)", [id, name, sha256(key)]);
    await t.query("INSERT INTO chain_heads (project_id, seq, hash) VALUES ($1, 0, $2)", [id, GENESIS]);
  });
  return { project: { id, name }, apiKey: key };
}

export async function projectByKey(db: Db, apiKey: string | undefined | null): Promise<Project | null> {
  if (!apiKey) return null;
  const rows = await db.query<Project>("SELECT id, name FROM projects WHERE api_key_hash = $1", [sha256(apiKey)]);
  return rows[0] ?? null;
}

const STR = (v: unknown, max = 200) => (typeof v === "string" && v.length ? v.slice(0, max) : null);

/** Checks one incoming event and returns a clean copy, or a reason it was refused. */
export function cleanEvent(raw: any): { event?: any; problem?: string } {
  if (!raw || typeof raw !== "object") return { problem: "not an object" };
  const id = STR(raw.id, 36);
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return { problem: "id must be a UUID" };
  const ts = new Date(raw.ts);
  if (Number.isNaN(ts.getTime())) return { problem: "ts must be an ISO date" };
  const tool = STR(raw.tool);
  if (!tool) return { problem: "tool is required" };
  if (raw.status !== "ok" && raw.status !== "error") return { problem: "status must be ok or error" };
  const duration = Number(raw.duration_ms);
  if (!Number.isFinite(duration) || duration < 0) return { problem: "duration_ms must be a number" };
  const args = raw.args === undefined ? null : redact(raw.args); // second pass, in case an SDK sent raw data
  if (JSON.stringify(args).length > 32_000) return { problem: "args larger than 32 KB" };
  const error = STR(raw.error, 2000);
  return {
    event: {
      id: id.toLowerCase(),
      ts: ts.toISOString(),
      session_id: STR(raw.session_id),
      user_id: STR(raw.user_id),
      client_name: STR(raw.client_name),
      client_version: STR(raw.client_version),
      server_name: STR(raw.server_name),
      server_version: STR(raw.server_version),
      tool,
      args,
      status: raw.status,
      error: error ? redactString(error) : null,
      duration_ms: Math.round(duration),
    },
  };
}

/** Appends events to the project's hash chain in one transaction. Events already stored (same id) are skipped. */
export async function ingest(db: Db, projectId: string, rawEvents: unknown[], signingKey?: string) {
  const accepted: any[] = [];
  const rejected: { index: number; problem: string }[] = [];
  rawEvents.forEach((raw, index) => {
    const { event, problem } = cleanEvent(raw);
    if (event) accepted.push(event);
    else rejected.push({ index, problem: problem! });
  });
  let stored = 0;
  let duplicates = 0;
  const storedEvents: any[] = [];
  if (accepted.length) {
    await db.tx(async (t) => {
      const [head] = await t.query("SELECT seq, hash FROM chain_heads WHERE project_id = $1 FOR UPDATE", [projectId]);
      let seq = Number(head.seq);
      let prev: string = head.hash;
      const existing = new Set(
        (await t.query<{ id: string }>("SELECT id::text AS id FROM events WHERE project_id = $1 AND id = ANY($2::uuid[])", [
          projectId,
          accepted.map((e) => e.id),
        ])).map((r) => r.id),
      );
      const seen = new Set<string>();
      for (const e of accepted.sort((a, b) => a.ts.localeCompare(b.ts))) {
        if (existing.has(e.id) || seen.has(e.id)) {
          duplicates++;
          continue;
        }
        seen.add(e.id);
        seq += 1;
        const row = { ...e, seq };
        const hash = linkHash(prev, row);
        await t.query(
          `INSERT INTO events (project_id, seq, id, ts, session_id, user_id, client_name, client_version, server_name,
             server_version, tool, args, status, error, duration_ms, prev_hash, hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [projectId, seq, e.id, e.ts, e.session_id, e.user_id, e.client_name, e.client_version, e.server_name,
            e.server_version, e.tool, JSON.stringify(e.args), e.status, e.error, e.duration_ms, prev, hash],
        );
        prev = hash;
        stored++;
        storedEvents.push({ ...row, hash });
      }
      await t.query("UPDATE chain_heads SET seq = $2, hash = $3, sig = $4 WHERE project_id = $1", [
        projectId, seq, prev, signingKey ? checkpointSig(signingKey, projectId, seq, prev) : null,
      ]);
    });
  }
  return { stored, duplicates, rejected, storedEvents };
}

const EVENT_COLUMNS = `seq, id::text AS id, ts, session_id, user_id, client_name, client_version, server_name,
  server_version, tool, args, status, error, duration_ms, prev_hash, hash`;

export async function* eventsInOrder(db: Db, projectId: string, pageSize = 1000) {
  let after = 0;
  for (;;) {
    const rows = await db.query(
      `SELECT ${EVENT_COLUMNS} FROM events WHERE project_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [projectId, after, pageSize],
    );
    if (!rows.length) return;
    for (const r of rows) yield r;
    after = Number(rows[rows.length - 1].seq);
  }
}

/** HMAC over a retention checkpoint, so someone with only database access cannot fake one to hide a deletion. */
export const checkpointSig = (key: string, projectId: string, seq: number, hash: string) =>
  createHmac("sha256", key).update(`${projectId}|${seq}|${hash}`).digest("hex");

const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function verify(db: Db, projectId: string, signingKey?: string): Promise<VerifyResult> {
  const [cp] = await db.query(
    "SELECT seq, hash, sig FROM chain_checkpoints WHERE project_id = $1 ORDER BY seq DESC LIMIT 1",
    [projectId],
  );
  if (cp && signingKey && !(cp.sig && sameHex(cp.sig, checkpointSig(signingKey, projectId, Number(cp.seq), cp.hash)))) {
    return { ok: false, checked: 0, startsAfterSeq: Number(cp.seq), brokenAtSeq: Number(cp.seq), reason: "retention checkpoint signature does not match" };
  }
  const all: any[] = [];
  for await (const e of eventsInOrder(db, projectId)) all.push(e);
  const result = verifyChain(all, cp ? { seq: Number(cp.seq), hash: cp.hash } : undefined);
  if (!result.ok) return result;
  // the chain itself cannot show that its newest events were deleted; the head record can
  const [head] = await db.query("SELECT seq, hash, sig FROM chain_heads WHERE project_id = $1", [projectId]);
  const headSeq = Number(head.seq);
  if (signingKey && !(head.sig && sameHex(head.sig, checkpointSig(signingKey, projectId, headSeq, head.hash)))) {
    return { ...result, ok: false, brokenAtSeq: headSeq, reason: "chain head signature does not match" };
  }
  const lastSeq = all.length ? Number(all[all.length - 1].seq) : Number(cp?.seq ?? 0);
  const lastHash = all.length ? all[all.length - 1].hash : cp?.hash ?? GENESIS;
  if (lastSeq !== headSeq || lastHash !== head.hash) {
    return { ...result, ok: false, brokenAtSeq: lastSeq + 1, reason: "the newest events are missing" };
  }
  return result;
}

/** The latest link: customers can store it elsewhere and compare later. */
export async function chainHead(db: Db, projectId: string) {
  const [head] = await db.query("SELECT seq, hash FROM chain_heads WHERE project_id = $1", [projectId]);
  return { seq: Number(head.seq), hash: head.hash as string };
}

export async function latestCheckpoint(db: Db, projectId: string) {
  const [cp] = await db.query(
    "SELECT seq, hash, sig FROM chain_checkpoints WHERE project_id = $1 ORDER BY seq DESC LIMIT 1",
    [projectId],
  );
  return cp ? { seq: Number(cp.seq), hash: cp.hash as string, sig: (cp.sig as string) ?? null } : null;
}

const SESSION_DAYS = 30;

export async function createSession(db: Db, projectId: string, role: "admin" | "viewer" = "admin", viewerId: string | null = null) {
  const token = randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO dashboard_sessions (token_hash, project_id, expires_at, role, viewer_id)
     VALUES ($1, $2, now() + make_interval(days => $3), $4, $5)`,
    [sha256(token), projectId, SESSION_DAYS, role, viewerId],
  );
  return { token, maxAge: SESSION_DAYS * 86_400 };
}

export async function projectBySession(db: Db, token: string | undefined | null): Promise<(Project & { role: "admin" | "viewer" }) | null> {
  if (!token) return null;
  const rows = await db.query<Project & { role: "admin" | "viewer" }>(
    `SELECT p.id, p.name, s.role FROM dashboard_sessions s JOIN projects p ON p.id = s.project_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

export const endSession = (db: Db, token: string | undefined | null) =>
  token ? db.query("DELETE FROM dashboard_sessions WHERE token_hash = $1", [sha256(token)]) : Promise.resolve([]);

/**
 * Deletes events older than the project's retention. The hash of the last deleted event is kept as a
 * checkpoint, so the remaining chain can still be verified from there.
 */
export async function applyRetention(db: Db, projectId: string, signingKey?: string, now = new Date()) {
  const [p] = await db.query("SELECT retention_days FROM projects WHERE id = $1", [projectId]);
  const days = Number(p?.retention_days);
  if (!days || days < 1) return { deleted: 0 };
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  return db.tx(async (t) => {
    // only a prefix of the chain can go: stop before the first event that is still inside the window
    const [first] = await t.query(
      "SELECT min(seq) AS seq FROM events WHERE project_id = $1 AND ts >= $2",
      [projectId, cutoff],
    );
    const [last] = await t.query("SELECT max(seq) AS seq FROM events WHERE project_id = $1", [projectId]);
    const upTo = first?.seq != null ? Number(first.seq) - 1 : Number(last?.seq ?? 0);
    if (upTo < 1) return { deleted: 0 };
    const [edge] = await t.query("SELECT seq, hash FROM events WHERE project_id = $1 AND seq = $2", [projectId, upTo]);
    if (!edge) return { deleted: 0 }; // already removed by an earlier run
    await t.query(
      "INSERT INTO chain_checkpoints (project_id, seq, hash, sig) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [projectId, upTo, edge.hash, signingKey ? checkpointSig(signingKey, projectId, upTo, edge.hash) : null],
    );
    const gone = await t.query("DELETE FROM events WHERE project_id = $1 AND seq <= $2 RETURNING seq", [projectId, upTo]);
    return { deleted: gone.length };
  });
}

export async function sessionEvents(db: Db, projectId: string, sessionId: string) {
  return db.query(
    `SELECT ${EVENT_COLUMNS} FROM events WHERE project_id = $1 AND session_id = $2 ORDER BY ts, seq LIMIT 1000`,
    [projectId, sessionId],
  );
}

const statusCache = new Map<string, { headSeq: number; at: number; result: VerifyResult }>();
const STATUS_TTL_MS = 5 * 60_000;

/**
 * The chain result for page headers, without walking the whole chain on every page view: a full verify runs
 * at most every 5 minutes per project, and again as soon as new events arrive (the head moved).
 */
export async function chainStatus(db: Db, projectId: string, signingKey?: string): Promise<VerifyResult & { checkedAt: string }> {
  const { seq } = await chainHead(db, projectId);
  const hit = statusCache.get(projectId);
  if (hit && hit.headSeq === seq && Date.now() - hit.at < STATUS_TTL_MS) {
    return { ...hit.result, checkedAt: new Date(hit.at).toISOString() };
  }
  const result = await verify(db, projectId, signingKey);
  const at = Date.now();
  statusCache.set(projectId, { headSeq: seq, at, result });
  return { ...result, checkedAt: new Date(at).toISOString() };
}
