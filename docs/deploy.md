# Deploying the agenttrail collector

The collector is one Node service and a Postgres database. Run both in your own cloud account and region; nothing is
sent anywhere else.

## 1. Build the image

```sh
docker build -t agenttrail-collector .
```

The image compiles the collector into one file in a build stage, then runs it on `node:24-slim` with production
dependencies only, as the unprivileged `node` user. It listens on port 8787 and has a Docker healthcheck on `/health`.

## 2. Run it with Postgres (Docker Compose)

```sh
export AGENTTRAIL_BOOTSTRAP_KEY="at_$(openssl rand -hex 24)"   # keep this in your secret store
export AGENTTRAIL_SIGNING_KEY="$(openssl rand -hex 32)"         # and this one, never in the database
export AGENTTRAIL_TRUST_PROXY=1                                 # only when Caddy (step 4) sits in front
docker compose up -d --build
docker compose logs collector                                   # "agenttrail collector on ..."
curl http://127.0.0.1:8787/health                               # {"ok":true}
```

`docker-compose.yml` starts Postgres 17 (data in the `pgdata` volume) and the collector, which waits until Postgres is
healthy. The collector port is bound to `127.0.0.1` only, so the proxy in step 4 is the only way in from outside.

Before using it beyond your own machine, change `POSTGRES_PASSWORD` and the password inside `DATABASE_URL` in
`docker-compose.yml`, or point `DATABASE_URL` at a managed Postgres (RDS, Cloud SQL, Azure Database for PostgreSQL)
and drop the `db` service.

To run the image on its own against an existing database:

```sh
docker run -d --name agenttrail -p 127.0.0.1:8787:8787 \
  -e DATABASE_URL="postgres://user:password@db-host:5432/agenttrail" \
  -e AGENTTRAIL_BOOTSTRAP_KEY="$AGENTTRAIL_BOOTSTRAP_KEY" \
  -e AGENTTRAIL_SIGNING_KEY="$AGENTTRAIL_SIGNING_KEY" \
  -e AGENTTRAIL_TRUST_PROXY=1 \
  agenttrail-collector
```

The tables are created on start. Starting again is safe: existing tables and data are kept.

## 3. Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | (none) | Postgres connection string. Without it the collector uses an embedded Postgres (PGlite) on disk, which is fine for a trial, not for production. |
| `PORT` | `8787` | Port the collector listens on inside the container. |
| `AGENTTRAIL_BOOTSTRAP_KEY` | (none) | API key for the project created on the very first start. If unset, a key is generated and printed once in the logs. Ignored once a project exists (a warning is logged if it does not match). |
| `AGENTTRAIL_SIGNING_KEY` | (none) | Signs the chain head (the newest event's seq and hash) and the checkpoints retention leaves behind. With it, someone who can write to the database cannot delete the newest events and move the head back, or fake a checkpoint, without `/v1/verify` saying so. Keep it outside the database (a secret store). Without it the collector logs a warning and nothing is signed. See "Turning the signing key on later" below. |
| `AGENTTRAIL_TRUST_PROXY` | (off) | Set to `1` when the collector runs behind your own TLS proxy (step 4). The collector then trusts `X-Forwarded-Proto`, so the dashboard login cookie is marked `Secure`. Leave it off when clients can reach the collector directly, or they could fake the header. |
| `AGENTTRAIL_PROJECT_NAME` | `My MCP server` | Name of the project created on the first start. |
| `PGLITE_DIR` | `/data/pgdata` in the image | Where the embedded Postgres keeps its files when `DATABASE_URL` is not set. Mount a volume at `/data` to keep them. |

An empty `AGENTTRAIL_BOOTSTRAP_KEY` counts as unset. Compose passes each of these through only when it is set in
your shell or `.env`.

**Turning the signing key on later.** The chain head of an existing project was stored unsigned, so the first
`/v1/verify` after you set the key reports `"chain head signature does not match"`. The next batch of events the
collector receives re-signs the head and verify passes again (we checked this: unsigned, key turned on, one ingest).
If you turn the key on during a quiet period, send one test event or expect that result until real traffic arrives.
Changing the key later has the same effect on the head, and old retention checkpoints signed with the old key stay
unverifiable, so pick the key once and keep it.

Trial without Postgres (one container, data in a volume):

```sh
docker run -d --name agenttrail -p 127.0.0.1:8787:8787 -v agenttrail-data:/data agenttrail-collector
docker logs agenttrail    # shows the generated API key once
```

## 4. Put it behind HTTPS

The SDK sends the API key on every request, and the dashboard login sets a session cookie. Always expose the
collector through a TLS proxy, never on plain HTTP, and set `AGENTTRAIL_TRUST_PROXY=1` so the cookie is marked
`Secure`. Caddy also redirects plain HTTP to HTTPS on its own.

Caddy gets and renews a certificate by itself. With the collector on the same host:

```caddyfile
# /etc/caddy/Caddyfile
audit.your-company.com {
	encode gzip
	reverse_proxy 127.0.0.1:8787
}
```

```sh
sudo systemctl reload caddy
curl https://audit.your-company.com/health
```

Point DNS for `audit.your-company.com` at the host first, and open ports 80 and 443 (80 is needed for the certificate
challenge). Then set the SDK's `endpoint` to `https://audit.your-company.com`.

If the collector runs on a different host from Caddy, keep port 8787 on a private network only.

## 5. Backups

The audit log is the product, so back up Postgres like any system of record.

- **Managed Postgres:** turn on automated backups with point-in-time recovery, and keep them in the same region as
  the database if data residency matters to you.
- **Postgres from the Compose file:** take a dump on a schedule and copy it off the host.

  ```sh
  docker compose exec -T db pg_dump -U agenttrail -Fc agenttrail > agenttrail-$(date +%F).dump
  ```

  Restore with the collector stopped, so nothing writes during the restore:

  ```sh
  docker compose stop collector
  docker compose exec -T db pg_restore -U agenttrail -d agenttrail --clean --if-exists < agenttrail-2026-01-31.dump
  docker compose start collector
  ```

- **Embedded Postgres (trial):** stop the container, then copy the `/data` volume.
- **Keep the chain head outside the database.** `GET /v1/head` returns `{"seq": ..., "hash": "..."}` for the newest
  event. Store it on a schedule somewhere the database admins cannot write (a different account's bucket with object
  lock, a ticket, an email to the auditor). Any export must later reach that seq with that hash.
- **Check a restore.** After restoring, call `GET /v1/verify` with the project key. It re-checks the whole hash chain
  and names the first event that does not match, so a broken or partial restore shows up at once.
- **Keep an export too.** `GET /v1/export` returns the kept events as JSON lines, each with its hash and the previous
  hash. After retention has removed old events, the first line is `{"checkpoint": {"seq", "hash", "sig"}}`, the link the
  file starts from. A copy in separate storage lets an auditor re-check the chain without the database:
  `npx tsx apps/collector/src/verify-file.ts export.jsonl` (add `--after-seq N --after-hash H` to start from a hash you
  kept).

## 6. Upgrades

```sh
git pull
docker compose up -d --build
```

Take a backup first. The collector applies its schema on start.

## 7. Manage projects (admin CLI)

Run it from a checkout of this repository (`npm ci` once), pointed at the same database as the collector with
`DATABASE_URL`, or with `PGLITE_DIR` for the embedded Postgres. It is not in the image yet.

```sh
export DATABASE_URL="postgres://user:password@db-host:5432/agenttrail"
npx tsx apps/collector/src/admin.ts project create "Payments ops"        # prints the new project's API key once
npx tsx apps/collector/src/admin.ts project list                         # id, name, created, events, last event, retention
npx tsx apps/collector/src/admin.ts key rotate <projectId>               # prints a new key once
npx tsx apps/collector/src/admin.ts project retention <projectId> 365    # or off
```

- **Rotating a key** stops the old key at once (every SDK still using it gets HTTP 401) and ends every dashboard
  login for that project. Put the new key in your servers' secret store before you rotate, then restart them.
- **Retention** is applied by the running collector once an hour, so older events disappear within the hour. Each
  removal leaves a checkpoint, so `/v1/verify` still passes for the events that are kept.
- **With the Compose file,** Postgres is reachable only inside the Compose network. Run the CLI from a machine that
  can reach the database, or publish the `db` port to `127.0.0.1` for the time you need it.
- **With the embedded Postgres,** stop the collector first: only one process can open a PGlite folder at a time.

### Read-only dashboard keys

`admin.ts viewer add <projectId> "<label>"` prints a viewer key once. It logs in to the dashboard and reads `/v1/verify`, `/v1/head` and `/v1/export`, but cannot send events or change alert rules and retention. Give it to auditors and teammates; keep the project API key in the MCP server. `viewer list <projectId>` and `viewer revoke <viewerId>` manage them.
