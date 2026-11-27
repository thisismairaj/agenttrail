import type { Series, Totals } from "./dashboard-data.js";
import { emptyState, esc, layout, pct, rangeSwitch, table, when, type Shell } from "./views.js";

const rangeLabel = (days: number) => (days === 1 ? "last 24 hours" : `last ${days} days`);
const prevLabel = (days: number) => (days === 1 ? "previous 24 h" : `previous ${days} d`);

function stamp(at: string, unit: Series["unit"]) {
  const iso = new Date(at).toISOString();
  return unit === "hour" ? `${iso.slice(5, 10)} ${iso.slice(11, 13)}:00` : iso.slice(5, 10);
}

/** Calls per bucket as inline SVG bars: grey for calls that worked, red on top for failures. */
export function chart(s: Series) {
  if (!s.buckets.length) return "";
  const max = Math.max(1, ...s.buckets.map((b) => b.calls));
  const w = 10;
  const h = 100;
  const bars = s.buckets
    .map((b, i) => {
      const x = i * w + 1.5;
      const okH = ((b.calls - b.errors) / max) * h;
      const errH = (b.errors / max) * h;
      const label = `${stamp(b.at, s.unit)} UTC: ${b.calls} calls, ${b.errors} failed`;
      return `<g><title>${esc(label)}</title><rect x="${x}" y="0" width="${w - 3}" height="${h}" fill="transparent"/>${
        b.calls
          ? `<rect x="${x}" y="${(h - okH).toFixed(2)}" width="${w - 3}" height="${okH.toFixed(2)}" rx="1.5" fill="var(--bar)"/>` +
            (b.errors ? `<rect x="${x}" y="${(h - okH - errH).toFixed(2)}" width="${w - 3}" height="${errH.toFixed(2)}" fill="var(--bad)"/>` : "")
          : `<rect x="${x}" y="${h - 1}" width="${w - 3}" height="1" fill="var(--line)"/>`
      }</g>`;
    })
    .join("");
  const total = s.buckets.reduce((n, b) => n + b.calls, 0);
  const vb = s.buckets.length * w;
  return `<div class="box"><div class="bar" style="margin-bottom:8px"><b>Calls per ${s.unit}</b>
<span class="legend"><span><i style="background:var(--bar)"></i>worked</span><span><i style="background:var(--bad)"></i>failed</span></span></div>
<div class="chart"><span class="y">${esc(max)}</span><svg viewBox="0 0 ${vb} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(`${total} calls, at most ${max} in one ${s.unit}`)}">
<line x1="0" y1="${h / 2}" x2="${vb}" y2="${h / 2}" stroke="var(--soft)" stroke-width="1" vector-effect="non-scaling-stroke"/>${bars}</svg></div>
<div class="axis"><span>${esc(stamp(s.buckets[0].at, s.unit))}</span><span>${esc(stamp(s.buckets[Math.floor(s.buckets.length / 2)].at, s.unit))}</span><span>${esc(stamp(s.buckets[s.buckets.length - 1].at, s.unit))}</span></div></div>`;
}

/** Change against the previous window. Only failures get a colour: fewer is good, more is bad. */
export function trend(now: number, before: number | undefined, days: number, failures = false) {
  if (before === undefined) return "";
  if (!before) return `<span class="trend">${now ? "none in the " : "same as the "}${esc(prevLabel(days))}</span>`;
  const change = ((now - before) / before) * 100;
  const arrow = change > 0 ? "↑" : change < 0 ? "↓" : "→";
  const tone = failures && change !== 0 ? (change > 0 ? " trend-worse" : " trend-better") : "";
  return `<span class="trend${tone}">${arrow} ${Math.abs(change).toFixed(0)}% vs ${esc(prevLabel(days))}</span>`;
}

const rate = (errors: number, calls: number) => {
  const r = calls ? (errors / calls) * 100 : 0;
  return `<span class="rate"><span class="${errors ? "err" : "muted"}">${esc(errors)} (${pct(errors, calls)})</span><i><b style="width:${r.toFixed(1)}%"></b></i></span>`;
};

export function sessionTable(sessions: any[], emptyHint: string) {
  return table(
    [{ label: "Session" }, { label: "User" }, { label: "Client" }, { label: "Calls", cls: "num" }, { label: "Failed", cls: "num" }, { label: "Tools", cls: "wide" }, { label: "Last call" }],
    sessions.map((s: any) => ({
      cells: [
        `<a href="/sessions/${encodeURIComponent(s.session_id)}"><code>${esc(String(s.session_id).slice(0, 13))}</code></a>`,
        esc(s.user_id ?? "unknown"),
        esc(s.client_name ?? ""),
        esc(s.calls),
        `<span class="${s.errors ? "err" : "muted"}">${esc(s.errors)}</span>`,
        (s.tools ?? []).slice(0, 6).map((x: string) => `<span class="pill">${esc(x)}</span>`).join(""),
        `<span class="muted">${when(s.ended)}</span>`,
      ],
    })),
    emptyState("No sessions in this range.", emptyHint),
  );
}

const NO_CALLS = "Add instrument() to your MCP server and call a tool. docs/quickstart.md shows the setup.";

export function overviewPage(shell: Shell, o: any, series?: Series, prev?: Totals) {
  const t = o.totals;
  const cards = [
    ["Tool calls", esc(t.calls), trend(t.calls, prev?.calls, o.days)],
    ["Failed", `${esc(t.errors)} <span class="muted" style="font-size:14px">${pct(t.errors, t.calls)}</span>`, trend(t.errors, prev?.errors, o.days, true)],
    ["Sessions", esc(t.sessions), trend(t.sessions, prev?.sessions, o.days)],
    ["Users", esc(t.users), trend(t.users, prev?.users, o.days)],
    ["Tools used", esc(t.tools_used), trend(t.tools_used, prev?.tools_used, o.days)],
  ]
    .map(([l, n, tr]) => `<div class="card"><div class="l">${esc(l)}</div><div class="n">${n}</div>${tr}</div>`)
    .join("");
  const tools = table(
    [{ label: "Tool", cls: "wide" }, { label: "Calls", cls: "num" }, { label: "Failure rate", cls: "num" }, { label: "Median", cls: "num" }, { label: "p95", cls: "num" }, { label: "Last used" }],
    o.tools.map((r: any) => ({
      cells: [`<code>${esc(r.tool)}</code>`, esc(r.calls), rate(r.errors, r.calls), `${esc(r.p50_ms)} ms`, `${esc(r.p95_ms)} ms`, `<span class="muted">${when(r.last_used)}</span>`],
    })),
    emptyState("No tool calls in this range.", NO_CALLS),
  );
  const failures = table(
    [{ label: "Tool" }, { label: "Error", cls: "wide" }, { label: "Times", cls: "num" }, { label: "Last seen" }],
    o.failures.map((f: any) => ({
      cells: [`<code>${esc(f.tool)}</code>`, `<span class="err">${esc(f.error ?? "")}</span>`, esc(f.times), `<span class="muted">${when(f.last_seen)}</span>`],
    })),
    emptyState("No failures in this range.", "Failed tool calls and their error text show up here."),
  );
  return layout(
    "Overview",
    `<p class="muted" style="margin:-16px 0 24px">Tool calls through your MCP server, ${esc(rangeLabel(o.days))}.</p>
<div class="kpis">${cards}</div><h2>Activity</h2>${series && t.calls ? chart(series) : ""}
<h2>Tools</h2>${tools}<h2>Top failures</h2>${failures}
<h2>Recent sessions</h2>${sessionTable(o.sessions.slice(0, 10), NO_CALLS)}${o.sessions.length > 10 ? `<p><a href="/sessions?days=${o.days}">All sessions</a></p>` : ""}`,
    shell,
    { actions: rangeSwitch("/", o.days) },
  );
}

export function sessionsPage(shell: Shell, o: any) {
  return layout(
    "Sessions",
    `<p class="muted" style="margin:-16px 0 24px">The latest 50 agent sessions, ${esc(rangeLabel(o.days))}. Open one to see each call in order.</p>
${sessionTable(o.sessions, NO_CALLS)}`,
    shell,
    { actions: rangeSwitch("/sessions", o.days) },
  );
}
