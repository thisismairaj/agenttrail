import { createHash } from "node:crypto";

export const GENESIS = "0".repeat(64);

/** JSON with object keys sorted at every level, so the same event always hashes the same way. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as any)[k])}`).join(",")}}`;
}

/** The fields that are covered by the hash. Change this only with a chain version bump. */
export function hashedFields(e: any) {
  return {
    seq: Number(e.seq),
    id: e.id,
    ts: new Date(e.ts).toISOString(),
    session_id: e.session_id ?? null,
    user_id: e.user_id ?? null,
    client_name: e.client_name ?? null,
    client_version: e.client_version ?? null,
    server_name: e.server_name ?? null,
    server_version: e.server_version ?? null,
    tool: e.tool,
    args: e.args ?? null,
    status: e.status,
    error: e.error ?? null,
    duration_ms: Number(e.duration_ms),
  };
}

export function linkHash(prevHash: string, event: unknown): string {
  return createHash("sha256").update(prevHash).update("\n").update(canonical(hashedFields(event))).digest("hex");
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  /** events up to this seq were removed by retention (0 = none) */
  startsAfterSeq: number;
  brokenAtSeq: number | null;
  reason: string | null;
}

/** Walks events in seq order and recomputes every link. */
export function verifyChain(events: any[], start?: { seq: number; hash: string }): VerifyResult {
  let prev = start?.hash ?? GENESIS;
  let expectedSeq = (start?.seq ?? 0) + 1;
  const base = expectedSeq - 1;
  for (const e of events) {
    const seq = Number(e.seq);
    if (seq !== expectedSeq) return { ok: false, checked: expectedSeq - 1 - base, startsAfterSeq: base, brokenAtSeq: expectedSeq, reason: "missing event" };
    if (e.prev_hash !== prev) return { ok: false, checked: seq - 1 - base, startsAfterSeq: base, brokenAtSeq: seq, reason: "link does not match the previous event" };
    if (linkHash(prev, e) !== e.hash) return { ok: false, checked: seq - 1 - base, startsAfterSeq: base, brokenAtSeq: seq, reason: "event content was changed" };
    prev = e.hash;
    expectedSeq++;
  }
  return { ok: true, checked: events.length, startsAfterSeq: base, brokenAtSeq: null, reason: null };
}
