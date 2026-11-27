import { emptyState, esc, layout, table, when, type Shell } from "./views.js";

function describe(r: any) {
  if (r.kind === "tool") return `Every call to <code>${esc(r.tool_pattern)}</code>`;
  if (r.kind === "amount") return `<code>${esc(r.tool_pattern)}</code> with <code>${esc(r.arg_path)}</code> above ${esc(r.threshold)}`;
  return `<code>${esc(r.tool_pattern)}</code> failing ${esc(r.threshold)} times in ${esc(r.window_minutes)} minutes`;
}

export function alertsPage(shell: Shell, rules: any[], alerts: any[], retentionDays: number | null, problem?: string) {
  const ruleTable = table(
    [{ label: "Name" }, { label: "Watches", cls: "wide" }, { label: "Sends to" }, { label: "" }],
    rules.map((r) => ({
      cells: [
        esc(r.name),
        describe(r),
        r.webhook_url ? "webhook" : "dashboard only",
        `<form method="post" action="/alerts/rules/${esc(r.id)}/delete"><button class="link">Delete</button></form>`,
      ],
    })),
    emptyState("No rules yet.", "Add one below, for example refunds above 500 or any call to a tool that changes records."),
  );
  const alertTable = table(
    [{ label: "When" }, { label: "Rule" }, { label: "What happened", cls: "wide" }, { label: "Event #", cls: "num" }],
    alerts.map((a) => ({
      cells: [`<span class="muted">${when(a.created_at)}</span>`, `<span class="flag">${esc(a.rule_name)}</span>`, esc(a.message), esc(a.event_seq ?? "")],
    })),
    emptyState("No alerts yet.", rules.length ? "Nothing has matched your rules so far." : "Alerts appear here once you add a rule."),
  );
  const body = `${problem ? `<div class="banner bad">${esc(problem)}</div>` : ""}
<h2 style="margin-top:0">Recent alerts</h2>${alertTable}
<h2>Rules</h2>${ruleTable}
<h2>Add a rule</h2>
<form method="post" action="/alerts/rules" class="rule box">
<label>Name<input name="name" required placeholder="Large refunds"></label>
<label>Type<select name="kind">
<option value="amount">An amount above a limit</option>
<option value="tool">Any call to a tool (for tools that change records)</option>
<option value="failures">Repeated failures</option></select></label>
<label>Tools (name, or * as a wildcard)<input name="tool_pattern" required placeholder="issue_refund or update_*"></label>
<label>Argument to check (amount rules)<input name="arg_path" placeholder="amount"></label>
<label>Limit, or number of failures<input name="threshold" placeholder="500"></label>
<label>Window in minutes (failure rules)<input name="window_minutes" placeholder="60"></label>
<label>Webhook URL (optional; Slack-style JSON with a text field)<input name="webhook_url" placeholder="https://hooks.slack.com/..."></label>
<button>Add rule</button></form>
<h2>Retention</h2>
<form method="post" action="/alerts/retention" class="rule box">
<label>Keep records for (days; empty keeps everything)<input name="retention_days" value="${esc(retentionDays ?? "")}" placeholder="365"></label>
<button>Save</button>
<p class="muted">Older records are deleted every hour. The hash of the last deleted record is kept, so the rest of the log can still be verified.</p></form>`;
  return layout("Alerts", body, shell, {
    extraCss: `form.rule{display:grid;gap:16px;max-width:600px;padding:24px}form.rule button{justify-self:start}form.rule p{margin:0}`,
  });
}
