// Re-checks an exported log offline, without the collector or its database:
//   npx tsx apps/collector/src/verify-file.ts agenttrail-export.jsonl [--after-seq N --after-hash H]
// An auditor can run this on the file alone. Exit code 0 = intact, 1 = broken, 2 = bad input.
import { readFileSync } from "node:fs";
import { verifyChain, type VerifyResult } from "./chain.js";

export function verifyExport(text: string, start?: { seq: number; hash: string }): VerifyResult {
  const events = text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l, i) => {
      try {
        return JSON.parse(l);
      } catch {
        throw new Error(`line ${i + 1} is not valid JSON`);
      }
    });
  // after a retention cut the export's first line is { checkpoint: { seq, hash, sig } }
  const cp = events[0]?.checkpoint;
  const rows = cp ? events.slice(1) : events;
  const fromFile = cp ? { seq: Number(cp.seq), hash: String(cp.hash) } : undefined;
  if (start && fromFile && (start.seq !== fromFile.seq || start.hash !== fromFile.hash)) {
    return { ok: false, checked: 0, startsAfterSeq: start.seq, brokenAtSeq: start.seq, reason: "the file's checkpoint does not match the one you kept" };
  }
  return verifyChain(rows, start ?? fromFile);
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()!);
if (isMain) {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) {
    console.error("usage: verify-file.ts <export.jsonl> [--after-seq N --after-hash H]");
    process.exit(2);
  }
  const flag = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const afterSeq = flag("--after-seq");
  const afterHash = flag("--after-hash");
  try {
    const r = verifyExport(readFileSync(file, "utf8"), afterSeq && afterHash ? { seq: Number(afterSeq), hash: afterHash } : undefined);
    if (r.ok) {
      console.log(`Intact: ${r.checked} events checked${r.startsAfterSeq ? `, starting after event #${r.startsAfterSeq}` : ""}.`);
      if (r.startsAfterSeq && !afterHash) {
        console.log("The file starts after a retention cut. Compare its first prev_hash with a hash you kept, or pass --after-seq and --after-hash.");
      }
      process.exit(0);
    }
    console.log(`Broken at event #${r.brokenAtSeq}: ${r.reason}. ${r.checked} events before it are intact.`);
    process.exit(1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(2);
  }
}
