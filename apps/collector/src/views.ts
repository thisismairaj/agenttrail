// Server-rendered pages. Every value goes through esc().
import type { VerifyResult } from "./chain.js";
import { CSS } from "./views-css.js";

export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const when = (d: unknown) => (d ? new Date(d as string).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "");
export const pct = (part: number, all: number) => (all ? `${((part / all) * 100).toFixed(1)}%` : "0%");

export type Page = "overview" | "sessions" | "audit" | "alerts";
/** What every dashboard page needs besides its own data: the project, the chain check, and where we are. */
export interface Shell {
  project: string;
  chain?: VerifyResult & { checkedAt?: string };
  page: Page;
}

/** A table column: its header, plus an optional class for its cells (num, err). */
export type Col = { label: string; cls?: string };
export type Row = { cells: string[]; cls?: string };

export const emptyState = (title: string, hint: string) => `<div class="empty"><b>${esc(title)}</b>${esc(hint)}</div>`;

/** Cells are HTML the caller already escaped. On a phone each row becomes a card, labelled from the headers. */
export function table(cols: Col[], rows: Row[], empty: string) {
  if (!rows.length) return `<div class="box">${empty}</div>`;
  const head = `<tr>${cols.map((c) => `<th${c.cls ? ` class="${esc(c.cls)}"` : ""}>${esc(c.label)}</th>`).join("")}</tr>`;
  const body = rows
    .map(
      (r) =>
        `<tr${r.cls ? ` class="${esc(r.cls)}"` : ""}>${r.cells
          .map((cell, i) => `<td data-l="${esc(cols[i]?.label)}"${cols[i]?.cls ? ` class="${esc(cols[i].cls)}"` : ""}>${cell}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<table class="rt">${head}${body}</table>`;
}

export function statusPill(v?: Shell["chain"]) {
  if (!v) return "";
  const at = v.checkedAt ? `<small class="muted">checked ${esc(when(v.checkedAt).slice(11))}</small>` : "";
  return `<span class="pillwrap">${pillOnly(v)}${at}</span>`;
}

function pillOnly(v: VerifyResult) {
  if (!v.ok) return `<a class="status s-bad" href="/audit">Broken at #${esc(v.brokenAtSeq)}</a>`;
  if (!v.checked && !v.startsAfterSeq) return `<a class="status s-warn" href="/audit">No events yet</a>`;
  const after = v.startsAfterSeq ? ` after #${esc(v.startsAfterSeq)}` : "";
  return `<a class="status s-ok" href="/audit">Chain intact, ${esc(v.checked)} event${v.checked === 1 ? "" : "s"}${after}</a>`;
}

const NAV: [Page, string, string][] = [
  ["overview", "/", "Overview"],
  ["sessions", "/sessions", "Sessions"],
  ["audit", "/audit", "Audit log"],
  ["alerts", "/alerts", "Alerts"],
];

function doc(title: string, inner: string, extraCss = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · agenttrail</title><style>${CSS}${extraCss}</style></head><body>${inner}</body></html>`;
}

/** The app frame: dark sidebar, then the page title with the chain status pill, then the page. */
export function layout(title: string, body: string, shell?: Shell, opts: { actions?: string; extraCss?: string } = {}) {
  if (!shell) return doc(title, `<main class="content">${body}</main>`, opts.extraCss);
  const nav = NAV.map(([key, href, label]) => `<a href="${href}"${key === shell.page ? ` class="on" aria-current="page"` : ""}>${label}</a>`).join("");
  return doc(
    title,
    `<div class="app"><aside class="side"><a class="brand" href="/"><i></i>agenttrail</a>
<div class="proj" title="More projects come later"><small>Project</small><b>${esc(shell.project)}</b></div>
<nav class="nav">${nav}</nav><a class="out" href="/logout">Log out</a></aside>
<main class="content"><div class="bar"><h1>${esc(title)}</h1><div class="bar">${opts.actions ?? ""}${statusPill(shell.chain)}</div></div>${body}</main></div>`,
    opts.extraCss,
  );
}

export function loginPage(error?: string) {
  return layout(
    "Log in",
    `<form class="login box" method="post" action="/login"><div class="brand" style="color:var(--ink)"><i></i>agenttrail</div>
<h1>Open your project</h1>${error ? `<p class="err">${esc(error)}</p>` : ""}
<label>Project API key<input name="key" type="password" autocomplete="off" required></label>
<button>Open</button><p class="muted">You stay logged in through a session cookie that scripts cannot read.</p></form>`,
  );
}

export function duration(ms: number) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
  return `${Math.floor(ms / 3_600_000)} h ${Math.round((ms % 3_600_000) / 60_000)} min`;
}

export const RANGES = [
  { days: 1, label: "24 h" },
  { days: 7, label: "7 d" },
  { days: 30, label: "30 d" },
] as const;

export const rangeSwitch = (path: string, days: number) =>
  `<nav class="seg" aria-label="Time range">${RANGES.map(
    (r) => `<a href="${path}?days=${r.days}"${r.days === days ? ` class="on" aria-current="true"` : ""}>${r.label}</a>`,
  ).join("")}</nav>`;
