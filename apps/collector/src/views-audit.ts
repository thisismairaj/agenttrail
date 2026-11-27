import type { AuditFilter } from "./dashboard-data.js";
import { emptyState, esc, layout, table, when, type Shell } from "./views.js";

const COPY_SCRIPT = `<script>document.getElementById("copy-head").addEventListener("click",function(){var t=this.getAttribute("data-copy"),s=document.getElementById("copied");navigator.clipboard.writeText(t).then(function(){s.textContent="Copied."},function(){s.textContent="Copy failed. Select the hash instead."})})</script>`;

export function auditPage(shell: Shell, events: any[], head: { seq: number; hash: string }, filter: AuditFilter = {}, tools: string[] = []) {
  const v = shell.chain;
  const kept = v?.startsAfterSeq
    ? ` Events up to #${esc(v.startsAfterSeq)} were removed by the retention setting; checking starts from the hash kept for #${esc(v.startsAfterSeq)}.`
    : "";
  const banner = !v
    ? ""
    : v.ok
      ? `<div class="banner good">Chain intact: all ${esc(v.checked)} events match their hashes.${kept}</div>`
      : `<div class="banner bad">Chain broken at event #${esc(v.brokenAtSeq)}: ${esc(v.reason)}. ${esc(v.checked)} events before it are intact.</div>`;
  const headBox = `<div class="box"><div class="bar" style="margin-bottom:8px"><b>Chain head</b>
<span><button type="button" class="ghost" id="copy-head" data-copy="${esc(JSON.stringify({ seq: head.seq, hash: head.hash }))}">Copy seq and hash</button> <span id="copied" class="muted" role="status"></span></span></div>
<p style="margin:0 0 8px">Newest event <b>#${esc(head.seq)}</b>, hash <code class="hash">${esc(head.hash)}</code></p>
<p class="muted" style="margin:0">Keep this somewhere the database admins cannot write, such as another account's storage or a note to your auditor. Every later export must reach this event with this hash. If it does not, events were cut.</p></div>${COPY_SCRIPT}`;
  const opt = (value: string, label: string, on: boolean) => `<option value="${esc(value)}"${on ? " selected" : ""}>${esc(label)}</option>`;
  const toolOptions = [opt("", "All tools", !filter.tool), ...tools.map((t) => opt(t, t, t === filter.tool))];
  if (filter.tool && !tools.includes(filter.tool)) toolOptions.push(opt(filter.tool, filter.tool, true));
  const filtered = Boolean(filter.tool || filter.status);
  const form = `<form class="filter" method="get" action="/audit">
<label>Tool<select name="tool">${toolOptions.join("")}</select></label>
<label>Result<select name="status">${opt("", "Any result", !filter.status)}${opt("ok", "ok", filter.status === "ok")}${opt("error", "error", filter.status === "error")}</select></label>
<button>Filter</button>${filtered ? `<a href="/audit" style="padding:8px 0">Clear</a>` : ""}</form>`;
  const rows = table(
    [{ label: "#", cls: "num" }, { label: "Time" }, { label: "Tool" }, { label: "Result", cls: "wide" }, { label: "Took", cls: "num" }, { label: "Arguments (masked)", cls: "wide" }, { label: "Hash" }],
    events.map((e) => ({
      cells: [
        esc(e.seq),
        `<span class="muted">${when(e.ts)}</span>`,
        `<code>${esc(e.tool)}</code>`,
        `<span class="${e.status === "ok" ? "ok" : "err"}">${esc(e.status)}</span>${e.error ? `<br><span class="err">${esc(e.error)}</span>` : ""}`,
        `${esc(e.duration_ms)} ms`,
        `<pre>${esc(JSON.stringify(e.args))}</pre>`,
        `<code class="muted">${esc(String(e.hash).slice(0, 12))}</code>`,
      ],
    })),
    filtered
      ? emptyState("No events match this filter.", "Pick another tool or result, or clear the filter.")
      : emptyState("No events yet.", "Every tool call your instrumented server handles is recorded here, hash-chained."),
  );
  return layout(
    "Audit log",
    `${banner}${headBox}<p><a href="/v1/export">Download the full log (JSON lines)</a> <span class="muted">Each line carries its hash and the previous one, so anyone can re-check it.</span></p>
<h2>${filtered ? "Latest 100 matching events" : "Latest 100 events"}</h2>${form}${rows}`,
    shell,
  );
}
