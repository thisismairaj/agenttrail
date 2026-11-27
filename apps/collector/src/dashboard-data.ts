// Read-only queries for the dashboard pages. No writes, no schema changes.
import type { Db } from "./db.js";

export type Status = "ok" | "error";
export interface Bucket {
  at: string;
  calls: number;
  errors: number;
}
export interface Series {
  unit: "hour" | "day";
  buckets: Bucket[];
}
export interface EventAlert {
  event_seq: number;
  rule_name: string;
  message: string;
}
export interface AuditFilter {
  tool?: string;
  status?: Status;
}

/** Calls per hour (1 day) or per day, over the same window as overview(), with empty buckets as zero. */
export async function callsOverTime(db: Db, projectId: string, days: number): Promise<Series> {
  const unit = days <= 1 ? "hour" : "day";
  const rows = await db.query<{ at: string; calls: number; errors: number }>(
    `WITH win AS (SELECT now() - make_interval(days => $2) AS since),
          slots AS (
            SELECT generate_series(date_trunc($3, (SELECT since FROM win)), date_trunc($3, now()),
                                   make_interval(hours => CASE WHEN $3 = 'hour' THEN 1 ELSE 24 END)) AS at)
     SELECT slots.at,
            count(e.seq)::int AS calls,
            count(e.seq) FILTER (WHERE e.status = 'error')::int AS errors
       FROM slots
       LEFT JOIN events e
         ON e.project_id = $1 AND e.ts > (SELECT since FROM win)
        AND date_trunc($3, e.ts) = slots.at
      GROUP BY slots.at ORDER BY slots.at`,
    [projectId, days, unit],
  );
  return { unit, buckets: rows.map((r) => ({ at: new Date(r.at).toISOString(), calls: r.calls, errors: r.errors })) };
}

export async function alertsForEvents(db: Db, projectId: string, seqs: number[]): Promise<EventAlert[]> {
  if (!seqs.length) return [];
  const rows = await db.query(
    `SELECT event_seq, rule_name, message FROM alerts
      WHERE project_id = $1 AND event_seq = ANY($2::bigint[]) ORDER BY created_at`,
    [projectId, seqs],
  );
  return rows.map((r) => ({ event_seq: Number(r.event_seq), rule_name: r.rule_name, message: r.message }));
}

/** Parses the audit page's query string. Anything else than ok or error is dropped, never passed on. */
export function parseAuditFilter(q: { tool?: string; status?: string }): AuditFilter {
  const tool = q.tool?.trim().slice(0, 200) || undefined;
  const status = q.status === "ok" || q.status === "error" ? q.status : undefined;
  return { tool, status };
}

export async function auditEvents(db: Db, projectId: string, f: AuditFilter) {
  return db.query(
    `SELECT seq, id::text AS id, ts, tool, args, status, error, duration_ms, hash FROM events
      WHERE project_id = $1 AND ($2::text IS NULL OR tool = $2) AND ($3::text IS NULL OR status = $3)
      ORDER BY seq DESC LIMIT 100`,
    [projectId, f.tool ?? null, f.status ?? null],
  );
}

export async function toolNames(db: Db, projectId: string): Promise<string[]> {
  const rows = await db.query<{ tool: string }>(
    "SELECT DISTINCT tool FROM events WHERE project_id = $1 ORDER BY tool LIMIT 500",
    [projectId],
  );
  return rows.map((r) => r.tool);
}

export interface Totals {
  calls: number;
  errors: number;
  sessions: number;
  users: number;
  tools_used: number;
}

/** The same totals as overview(), for the window just before it, so the cards can show a trend. */
export async function previousTotals(db: Db, projectId: string, days: number): Promise<Totals> {
  const [t] = await db.query<Totals>(
    `SELECT count(*)::int AS calls,
            count(*) FILTER (WHERE status = 'error')::int AS errors,
            count(DISTINCT session_id)::int AS sessions,
            count(DISTINCT user_id)::int AS users,
            count(DISTINCT tool)::int AS tools_used
       FROM events WHERE project_id = $1
        AND ts > now() - make_interval(days => $2 * 2) AND ts <= now() - make_interval(days => $2)`,
    [projectId, days],
  );
  return t;
}
