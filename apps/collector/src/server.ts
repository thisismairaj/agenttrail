import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { liteDb, migrate, pgDb } from "./db.js";
import { applyRetention, createProject, projectByKey } from "./store.js";

// DATABASE_URL = Postgres in production; without it, an embedded Postgres in ./.pgdata for a local trial.
const db = process.env.DATABASE_URL ? await pgDb(process.env.DATABASE_URL) : await liteDb(process.env.PGLITE_DIR ?? "./.pgdata");
await migrate(db);

// First run: create a project. MCPLEDGER_BOOTSTRAP_KEY sets its API key; otherwise one is generated and shown once.
const [{ n }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM projects");
if (n === 0) {
  const fixed = process.env.MCPLEDGER_BOOTSTRAP_KEY || undefined; // an empty value counts as unset
  const { project, apiKey } = await createProject(db, process.env.MCPLEDGER_PROJECT_NAME ?? "My MCP server", fixed);
  console.log(`Created project "${project.name}".`);
  if (!fixed) console.log(`API key (shown once, keep it safe): ${apiKey}`);
} else if (process.env.MCPLEDGER_BOOTSTRAP_KEY && !(await projectByKey(db, process.env.MCPLEDGER_BOOTSTRAP_KEY))) {
  console.warn("MCPLEDGER_BOOTSTRAP_KEY does not match an existing project; it was ignored.");
}

// MCPLEDGER_SIGNING_KEY signs retention checkpoints; keep it outside the database (an env var or a secret store)
const signingKey = process.env.MCPLEDGER_SIGNING_KEY || undefined;
if (!signingKey) console.warn("MCPLEDGER_SIGNING_KEY is not set: retention checkpoints will not be signed.");

// retention: hourly, for every project that has it switched on
const sweep = async () => {
  for (const { id } of await db.query<{ id: string }>("SELECT id FROM projects WHERE retention_days IS NOT NULL")) {
    try {
      const { deleted } = await applyRetention(db, id, signingKey);
      if (deleted) console.log(`retention: removed ${deleted} old events from project ${id}`);
    } catch (err) {
      console.error("retention failed", err);
    }
  }
};
setInterval(sweep, 3_600_000).unref();
void sweep();

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: createApp(db, { signingKey, trustProxy: process.env.MCPLEDGER_TRUST_PROXY === "1" }).fetch, port });
console.log(`mcpledger collector on http://localhost:${port}`);
