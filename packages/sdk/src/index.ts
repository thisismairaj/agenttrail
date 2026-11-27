import { randomUUID } from "node:crypto";
import { maskValues, redact, redactString, secretValues } from "./redact.js";
import { flushWhenEnded } from "./exit.js";
import { leaseSender, type SenderOptions, type TrailEvent } from "./transport.js";

export { redact, redactString, MASK } from "./redact.js";
export type { TrailEvent } from "./transport.js";

type Handler = (request: any, extra: any) => Promise<any>;

interface ProtocolLike {
  _requestHandlers: Map<string, Handler>;
  getClientVersion?: () => { name?: string; version?: string } | undefined;
  _serverInfo?: { name?: string; version?: string };
}

export interface InstrumentOptions extends Partial<SenderOptions> {
  apiKey: string;
  endpoint?: string;
  /** Return the end user behind a session (from your auth), if you know it. */
  identify?: (extra: any) => string | null | undefined;
  /** Extra argument names to mask, on top of passwords, tokens, keys, PINs and card codes. */
  redactKeys?: RegExp[];
  /** Turn redaction off only for local testing. */
  disableRedaction?: boolean;
}

export interface Trail {
  /** Sends everything queued for this destination, including events from other servers that share it. */
  flush(): Promise<void>;
  /** Flushes; the last Trail on a shared sender also stops its timer. */
  close(): Promise<void>;
  /** Events the shared sender could not deliver. */
  readonly dropped: number;
}

const WRAPPED = Symbol.for("agenttrail.wrapped");

function lowLevel(server: any): ProtocolLike {
  // McpServer keeps the protocol object in .server; a low-level Server is the protocol object itself
  const p = server?._requestHandlers instanceof Map ? server : server?.server;
  if (!(p?._requestHandlers instanceof Map)) {
    throw new Error("agenttrail: pass an McpServer or Server from @modelcontextprotocol/sdk");
  }
  return p as ProtocolLike;
}

/** Records every tools/call on this MCP server and sends it to the collector. */
export function instrument(server: unknown, opts: InstrumentOptions): Trail {
  const proto = lowLevel(server);
  // Servers that report to the same collector with the same key share one sender (see leaseSender)
  const lease = leaseSender({ ...opts, endpoint: opts.endpoint ?? "http://localhost:8787" } as SenderOptions);
  const sender = lease.sender;

  // mask first, then cut, so a value cut in half cannot slip past the patterns
  const clean = (s: string | null, secrets: string[]) => {
    if (!s) return s;
    return (opts.disableRedaction ? s : maskValues(redactString(s), secrets)).slice(0, MAX_ERROR);
  };

  // stdio and in-memory connections carry no session id, so each connection gets its own.
  // Over HTTP without a session id (a stateless transport) there is no session to name: one transport serves
  // every client, or a new one is made per request, so neither can stand in for a session.
  const connectionIds = new WeakMap<object, string>();
  const sessionOf = (extra: any): string | null => {
    if (extra?.sessionId) return String(extra.sessionId);
    if (extra?.requestInfo) return null;
    const conn = ((proto as any).transport ?? proto) as object;
    let id = connectionIds.get(conn);
    if (!id) connectionIds.set(conn, (id = `conn-${randomUUID()}`));
    return id;
  };

  const wrap = (handler: Handler): Handler => {
    if ((handler as any)[WRAPPED]) return handler;
    const wrapped: Handler = async (request, extra) => {
      const started = performance.now();
      flushWhenEnded((proto as any).transport?._stdin); // StdioServerTransport keeps its input stream here
      const base = {
        id: randomUUID(),
        ts: new Date().toISOString(),
        session_id: sessionOf(extra),
        user_id: safe(() => opts.identify?.(extra)) ?? null,
        client_name: proto.getClientVersion?.()?.name ?? null,
        client_version: proto.getClientVersion?.()?.version ?? null,
        server_name: proto._serverInfo?.name ?? null,
        server_version: proto._serverInfo?.version ?? null,
        tool: String(request?.params?.name ?? "unknown"),
        args: fit(opts.disableRedaction ? request?.params?.arguments ?? null : redact(request?.params?.arguments ?? null, opts.redactKeys)),
      };
      const secrets = opts.disableRedaction ? [] : secretValues(request?.params?.arguments, opts.redactKeys);
      try {
        const result = await handler(request, extra);
        const isError = Boolean(result?.isError);
        sender.push({
          ...base,
          status: isError ? "error" : "ok",
          error: isError ? clean(firstText(result), secrets) : null,
          duration_ms: Math.round(performance.now() - started),
        } as TrailEvent);
        return result;
      } catch (err) {
        sender.push({
          ...base,
          status: "error",
          error: clean(err instanceof Error ? err.message : String(err), secrets),
          duration_ms: Math.round(performance.now() - started),
        } as TrailEvent);
        throw err;
      }
    };
    (wrapped as any)[WRAPPED] = true;
    return wrapped;
  };

  const map = proto._requestHandlers;
  const existing = map.get("tools/call");
  if (existing) map.set("tools/call", wrap(existing));
  // McpServer registers its tools/call handler when the first tool is added, so catch later sets too
  const originalSet = map.set.bind(map);
  map.set = (key: string, value: Handler) => originalSet(key, key === "tools/call" ? wrap(value) : value);

  return {
    flush: () => sender.flush(),
    close: () => lease.release(),
    get dropped() {
      return sender.dropped;
    },
  };
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function firstText(result: any): string | null {
  const item = Array.isArray(result?.content) ? result.content.find((c: any) => c?.type === "text") : null;
  return item?.text ? String(item.text) : null;
}

const MAX_ERROR = 500;
const MAX_ARGS_BYTES = 32_000; // the collector rejects larger args

function fit(args: unknown): unknown {
  const size = safe(() => JSON.stringify(args)?.length ?? 0);
  if (size === undefined) return { "[unserializable]": "arguments could not be turned into JSON" };
  return size <= MAX_ARGS_BYTES ? args : { "[truncated]": `${size} bytes of arguments` };
}
