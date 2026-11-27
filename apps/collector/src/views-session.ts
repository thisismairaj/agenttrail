import type { EventAlert } from "./dashboard-data.js";
import { duration, esc, layout, pct, when, type Shell } from "./views.js";

const time = (d: unknown) => when(d).slice(11);

/** One session as a vertical timeline: a dot per call, green or red, the masked arguments folded away. */
export function sessionPage(shell: Shell, sessionId: string, events: any[], alerts: EventAlert[] = []) {
  const first = events[0] ?? {};
  const last = events[events.length - 1] ?? {};
  const span = new Date(last.ts).getTime() + Number(last.duration_ms ?? 0) - new Date(first.ts).getTime();
  const failed = events.filter((e) => e.status !== "ok").length;
  const facts: [string, string][] = [
    ["User", first.user_id ?? "unknown"],
    ["Client", `${first.client_name ?? "unknown"} ${first.client_version ?? ""}`.trim()],
    ["Server", `${first.server_name ?? "unknown"} ${first.server_version ?? ""}`.trim()],
    ["Calls", String(events.length)],
    ["Failed", `${failed} (${pct(failed, events.length)})`],
    ["Duration", Number.isFinite(span) ? duration(Math.max(span, 0)) : ""],
  ];
  const bySeq = new Map<number, EventAlert[]>();
  for (const a of alerts) bySeq.set(a.event_seq, [...(bySeq.get(a.event_seq) ?? []), a]);
  const items = events
    .map((e) => {
      const fired = bySeq.get(Number(e.seq)) ?? [];
      const ok = e.status === "ok";
      const cls = [ok ? "" : "e", fired.length ? "a" : ""].filter(Boolean).join(" ");
      return `<li${cls ? ` class="${cls}"` : ""}><div class="h"><code>${esc(e.tool)}</code>
<span class="${ok ? "ok" : "err"}">${ok ? "ok" : "failed"}</span><span class="muted">${esc(time(e.ts))}</span><span class="muted">${esc(e.duration_ms)} ms</span>
<span class="muted mono">#${esc(e.seq)} · ${esc(String(e.hash).slice(0, 12))}</span></div>
${e.error ? `<div class="err">${esc(e.error)}</div>` : ""}${fired.map((a) => `<span class="flag" title="${esc(a.message)}">Alert: ${esc(a.rule_name)}</span> `).join("")}
<details><summary>Arguments (masked)</summary><pre>${esc(JSON.stringify(e.args, null, 2))}</pre></details></li>`;
    })
    .join("");
  const note = alerts.length
    ? `<p class="err">${esc(alerts.length)} alert${alerts.length === 1 ? "" : "s"} fired in this session. Those calls have a red border.</p>`
    : "";
  return layout(
    "Session",
    `<p class="muted" style="margin:-16px 0 24px"><a href="/sessions">Sessions</a> / <code class="hash">${esc(sessionId)}</code></p>
<div class="box"><dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></div>
<h2>Calls in order</h2>${note}<ol class="tl">${items}</ol>`,
    shell,
  );
}
