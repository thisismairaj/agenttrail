import type { Db } from "./db.js";

export async function overview(db: Db, projectId: string, days = 7) {
  const [totals] = await db.query(
    `SELECT count(*)::int AS calls,
            count(*) FILTER (WHERE status = 'error')::int AS errors,
            count(DISTINCT session_id)::int AS sessions,
            count(DISTINCT user_id)::int AS users,
            count(DISTINCT tool)::int AS tools_used
       FROM events WHERE project_id = $1 AND ts > now() - make_interval(days => $2)`,
    [projectId, days],
  );
  const tools = await db.query(
    `SELECT tool,
            count(*)::int AS calls,
            count(*) FILTER (WHERE status = 'error')::int AS errors,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms))::int AS p50_ms,
            round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::int AS p95_ms,
            max(ts) AS last_used
       FROM events WHERE project_id = $1 AND ts > now() - make_interval(days => $2)
      GROUP BY tool ORDER BY calls DESC LIMIT 100`,
    [projectId, days],
  );
  const sessions = await db.query(
    `SELECT session_id, min(ts) AS started, max(ts) AS ended, count(*)::int AS calls,
            count(*) FILTER (WHERE status = 'error')::int AS errors,
            max(user_id) AS user_id, max(client_name) AS client_name,
            array_agg(DISTINCT tool) AS tools
       FROM events WHERE project_id = $1 AND session_id IS NOT NULL AND ts > now() - make_interval(days => $2)
      GROUP BY session_id ORDER BY max(ts) DESC LIMIT 50`,
    [projectId, days],
  );
  const failures = await db.query(
    `SELECT tool, error, count(*)::int AS times, max(ts) AS last_seen
       FROM events WHERE project_id = $1 AND status = 'error' AND ts > now() - make_interval(days => $2)
      GROUP BY tool, error ORDER BY times DESC, last_seen DESC LIMIT 20`,
    [projectId, days],
  );
  return { totals, tools, sessions, failures, days };
}
