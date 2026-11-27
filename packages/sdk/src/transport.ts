import { installExitFlush } from "./exit.js";

// Sends events in batches. Never throws into the MCP server: a down collector must not break tools.

export interface TrailEvent {
  id: string;
  ts: string;
  session_id: string | null;
  user_id: string | null;
  client_name: string | null;
  client_version: string | null;
  server_name: string | null;
  server_version: string | null;
  tool: string;
  args: unknown;
  status: "ok" | "error";
  error: string | null;
  duration_ms: number;
}

export interface SenderOptions {
  endpoint: string;
  apiKey: string;
  flushIntervalMs?: number;
  maxBatch?: number;
  maxQueue?: number;
  fetchImpl?: typeof fetch;
  onError?: (err: unknown) => void;
}

export class Sender {
  private queue: TrailEvent[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | null = null;
  private deadline: number | null = null; // set by flushBy(): nothing is sent after it
  dropped = 0;

  constructor(private opts: SenderOptions) {
    const every = opts.flushIntervalMs ?? 2000;
    if (every > 0) {
      this.timer = setInterval(() => void this.flush(), every);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  push(ev: TrailEvent) {
    if (this.queue.length >= (this.opts.maxQueue ?? 10_000)) {
      this.queue.shift();
      this.dropped++;
    }
    this.queue.push(ev);
    if (this.queue.length >= (this.opts.maxBatch ?? 50)) void this.flush();
  }

  get pending(): number {
    return this.queue.length;
  }

  private left(): number | null {
    return this.deadline === null ? null : this.deadline - Date.now();
  }

  async flush(): Promise<void> {
    if (this.inFlight) await this.inFlight;
    if (!this.queue.length) return;
    const left = this.left();
    if (left !== null && left <= 0) {
      this.dropped += this.queue.length;
      this.queue = [];
      return;
    }
    const batch = this.queue.splice(0, this.opts.maxBatch ?? 50);
    this.inFlight = this.send(batch).finally(() => {
      this.inFlight = null;
    });
    await this.inFlight;
    if (this.queue.length) await this.flush();
  }

  private async send(batch: TrailEvent[]) {
    const f = this.opts.fetchImpl ?? fetch;
    for (let attempt = 0; attempt < 3; attempt++) {
      const left = this.left();
      if (left !== null && left <= 0) break;
      try {
        const res = await f(`${this.opts.endpoint.replace(/\/$/, "")}/v1/events`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
          body: JSON.stringify({ events: batch }),
          signal: left === null ? undefined : AbortSignal.timeout(left),
        });
        if (res.ok) {
          const rejected = await rejectedIn(res);
          if (rejected.length) {
            this.dropped += rejected.length;
            this.opts.onError?.(new Error(`agenttrail: collector rejected ${rejected.length} events: ${JSON.stringify(rejected.slice(0, 3))}`));
          }
          return;
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          this.opts.onError?.(new Error(`agenttrail: collector refused the batch (HTTP ${res.status})`));
          this.dropped += batch.length;
          return; // a bad key or bad data will not get better by retrying
        }
      } catch (err) {
        if (attempt === 2) this.opts.onError?.(err);
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, Math.max(0, Math.min(250 * 2 ** attempt, this.left() ?? Infinity))));
    }
    // give up on this batch but keep the server running
    this.dropped += batch.length;
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  /** Sends what is queued for at most `ms`; whatever is left after that counts as dropped. For process exit. */
  async flushBy(ms: number) {
    this.deadline = Date.now() + ms;
    try {
      await this.flush();
    } finally {
      this.deadline = null;
    }
  }
}

export interface SenderLease {
  sender: Sender;
  /** Flushes; the last lease on a sender also stops its timer and removes it. Safe to call twice. */
  release(): Promise<void>;
}

// One sender per destination in a process, so a server built per request (stateless HTTP) still sends
// through one queue and one timer. fetchImpl is part of the destination: a custom fetch is a different route.
const senders = new Map<string, { sender: Sender; users: number }>();
const fetchIds = new WeakMap<object, number>();
let lastFetchId = 0;

function destination(opts: SenderOptions): string {
  let fetchId = 0;
  if (opts.fetchImpl) {
    fetchId = fetchIds.get(opts.fetchImpl) ?? ++lastFetchId;
    fetchIds.set(opts.fetchImpl, fetchId);
  }
  return JSON.stringify([opts.apiKey, opts.endpoint.replace(/\/$/, ""), fetchId]);
}

/** Shares a sender with every other caller for the same destination. Sending options come from the first caller. */
export function leaseSender(opts: SenderOptions): SenderLease {
  const key = destination(opts);
  let entry = senders.get(key);
  if (!entry) senders.set(key, (entry = { sender: new Sender(opts), users: 0 }));
  installExitFlush(
    () => [...senders.values()].some((e) => e.sender.pending > 0),
    (ms) => Promise.all([...senders.values()].map((e) => e.sender.flushBy(ms))).then(() => undefined),
  );
  entry.users++;
  const { sender } = entry;
  let released = false;
  return {
    sender,
    async release() {
      if (released) return sender.flush();
      released = true;
      const current = senders.get(key);
      if (current?.sender === sender && --current.users === 0) {
        senders.delete(key);
        return sender.close();
      }
      return sender.flush();
    },
  };
}

/** The collector answers 202 with the events it refused, such as args over 32 KB. */
async function rejectedIn(res: Response): Promise<unknown[]> {
  try {
    const body = (await res.json()) as { rejected?: unknown };
    return Array.isArray(body?.rejected) ? body.rejected : [];
  } catch {
    return [];
  }
}
