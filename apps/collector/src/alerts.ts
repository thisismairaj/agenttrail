import { randomUUID } from "node:crypto";
import type { Db } from "./db.js";

export type RuleKind = "tool" | "amount" | "failures";

export interface Rule {
  id: string;
  name: string;
  kind: RuleKind;
  tool_pattern: string;
  arg_path: string | null;
  threshold: number | null;
  window_minutes: number | null;
  webhook_url: string | null;
}

/** "issue_refund", "update_*", "*" */
export function toolMatches(pattern: string, tool: string): boolean {
  const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(tool);
}

/** Reads "amount" or "payment.amount" from the arguments; numbers in strings count too. */
export function numberAt(args: unknown, path: string): number | null {
  let v: any = args;
  for (const key of path.split(".")) {
    if (v == null || typeof v !== "object") return null;
    v = v[key];
  }
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function validateRule(input: Record<string, unknown>): { rule?: Omit<Rule, "id">; problem?: string } {
  const name = String(input.name ?? "").trim().slice(0, 120);
  const kind = String(input.kind ?? "") as RuleKind;
  const tool_pattern = String(input.tool_pattern ?? "").trim().slice(0, 200);
  if (!name) return { problem: "Give the rule a name." };
  if (!["tool", "amount", "failures"].includes(kind)) return { problem: "Pick a rule type." };
  if (!tool_pattern) return { problem: "Say which tools it watches (a name, or * as a wildcard)." };
  const webhook = String(input.webhook_url ?? "").trim();
  if (webhook && !/^https?:\/\/[^\s]+$/i.test(webhook)) return { problem: "The webhook must be an http(s) URL." };
  const rule: Omit<Rule, "id"> = { name, kind, tool_pattern, arg_path: null, threshold: null, window_minutes: null, webhook_url: webhook || null };
  if (kind === "amount") {
    rule.arg_path = String(input.arg_path ?? "").trim() || null;
    rule.threshold = Number(input.threshold);
    if (!rule.arg_path || !/^[A-Za-z0-9_.]+$/.test(rule.arg_path)) return { problem: "Name the argument to check, like amount." };
    if (!Number.isFinite(rule.threshold)) return { problem: "The limit must be a number." };
  }
  if (kind === "failures") {
    rule.threshold = Math.round(Number(input.threshold));
    rule.window_minutes = Math.round(Number(input.window_minutes) || 60);
    if (!(rule.threshold >= 1)) return { problem: "The number of failures must be 1 or more." };
    if (!(rule.window_minutes >= 1 && rule.window_minutes <= 10_080)) return { problem: "The window must be 1 to 10,080 minutes." };
  }
  return { rule };
}

export async function createRule(db: Db, projectId: string, rule: Omit<Rule, "id">) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO alert_rules (id, project_id, name, kind, tool_pattern, arg_path, threshold, window_minutes, webhook_url)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, projectId, rule.name, rule.kind, rule.tool_pattern, rule.arg_path, rule.threshold, rule.window_minutes, rule.webhook_url],
  );
  return id;
}

export const listRules = (db: Db, projectId: string) =>
  db.query<Rule>("SELECT id::text AS id, name, kind, tool_pattern, arg_path, threshold, window_minutes, webhook_url FROM alert_rules WHERE project_id = $1 ORDER BY created_at", [projectId]);

export const deleteRule = (db: Db, projectId: string, id: string) =>
  db.query("DELETE FROM alert_rules WHERE project_id = $1 AND id = $2::uuid", [projectId, id]);

export const recentAlerts = (db: Db, projectId: string, limit = 100) =>
  db.query("SELECT rule_name, event_seq, message, created_at FROM alerts WHERE project_id = $1 ORDER BY created_at DESC LIMIT $2", [projectId, limit]);

/** Checks newly stored events against the project's rules, stores alerts and calls webhooks. */
export async function evaluate(db: Db, projectId: string, events: any[], post: typeof fetch = fetch) {
  if (!events.length) return [];
  const rules = await listRules(db, projectId);
  const fired: { rule: Rule; seq: number; message: string }[] = [];
  for (const rule of rules) {
    for (const e of events) {
      if (!toolMatches(rule.tool_pattern, e.tool)) continue;
      if (rule.kind === "tool") {
        fired.push({ rule, seq: e.seq, message: `${e.tool} was called by ${e.user_id ?? "an unknown user"} (${e.status})` });
      } else if (rule.kind === "amount" && rule.arg_path) {
        const n = numberAt(e.args, rule.arg_path);
        if (n !== null && n > Number(rule.threshold)) {
          fired.push({ rule, seq: e.seq, message: `${e.tool}: ${rule.arg_path} = ${n}, above the limit of ${rule.threshold} (user ${e.user_id ?? "unknown"})` });
        }
      } else if (rule.kind === "failures" && e.status === "error") {
        const [{ n }] = await db.query(
          `SELECT count(*)::int AS n FROM events WHERE project_id = $1 AND status = 'error' AND tool = $2
             AND ts > now() - make_interval(mins => $3)`,
          [projectId, e.tool, rule.window_minutes],
        );
        // fire once when the count reaches the threshold, not on every failure after it
        if (n === Number(rule.threshold)) {
          fired.push({ rule, seq: e.seq, message: `${e.tool} failed ${n} times in ${rule.window_minutes} minutes. Last error: ${e.error ?? "none"}` });
        }
      }
    }
  }
  for (const f of fired) {
    await db.query(
      "INSERT INTO alerts (id, project_id, rule_id, rule_name, event_seq, message) VALUES ($1,$2,$3::uuid,$4,$5,$6)",
      [randomUUID(), projectId, f.rule.id, f.rule.name, f.seq, f.message],
    );
    if (f.rule.webhook_url) {
      // text works for Slack-style hooks; the other fields are for anything else
      const body = JSON.stringify({ text: `[agenttrail] ${f.rule.name}: ${f.message}`, rule: f.rule.name, event_seq: f.seq, message: f.message });
      post(f.rule.webhook_url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(5000) }).catch(() => {});
    }
  }
  return fired;
}
