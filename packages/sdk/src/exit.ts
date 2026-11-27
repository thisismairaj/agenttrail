// Flushes the shared senders once when the process is about to end, so the last events of a stdio server
// are not lost. Exit is never held longer than EXIT_FLUSH_MS.

export const EXIT_FLUSH_MS = 2000;
let installed = false;
let flushAll: () => Promise<void> = async () => {};
const watched = new WeakSet<object>();

/** `pending` says whether anything is queued; `flush(ms)` sends it within ms. Both come from the sender registry. */
export function installExitFlush(pending: () => boolean, flush: (ms: number) => Promise<void>) {
  if (installed || typeof process === "undefined" || typeof process.once !== "function") return;
  installed = true;

  flushAll = () => flush(EXIT_FLUSH_MS);

  // Natural exit: the timer is unref'd, so without this the queue is simply abandoned. The flush keeps the
  // loop alive; beforeExit fires again afterwards and stops once nothing is pending.
  process.on("beforeExit", () => {
    if (pending()) void flushAll();
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void flushAll().finally(() => {
        // Our listener replaced the default action. With no other listener, re-raise so the process still ends
        // the way it would have.
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
      });
    });
  }
}

/**
 * A stdio client ends stdin and waits about 2 s before it sends SIGTERM (a hard kill on Windows), so a stdio
 * server flushes as soon as its stdin ends. Only streams a transport already reads are watched, so an HTTP
 * server never opens stdin because of this.
 */
export function flushWhenEnded(stream: unknown) {
  const s = stream as { once?: (event: string, fn: () => void) => unknown } | null;
  if (!s || typeof s.once !== "function" || watched.has(s)) return;
  watched.add(s);
  s.once("end", () => void flushAll());
}
