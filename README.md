<img src="docs/brand/mcpledger-wordmark-light.png" alt="MCPLedger" height="56">

# MCPLedger

A bank statement for your AI agents: every action they take on your systems, in order, in a record nobody can
quietly edit.

## Why you would want it, in plain words

**First, MCP in 30 seconds.** AI assistants such as Claude, ChatGPT and Cursor can now do things, not just answer.
To let them, a company writes an *MCP server*: a small program that offers the assistant a list of actions it may
take, such as "look up a customer", "issue a refund" or "freeze a card". MCP (Model Context Protocol) is the standard
way assistants talk to those servers. Each time the assistant takes an action, that is a *tool call*.

**The problem.** Once an agent can issue refunds or edit customer records, someone will ask: *what exactly did the
agent do, for whom, with which data, and can you prove it?* It might be your auditor, a regulator, a customer
disputing a refund, or your own team after a mistake. Most teams cannot answer. The agent's actions are spread
across chat histories and app logs, often with card numbers in plain text, and anyone with database access could
change them afterwards.

**What MCPLedger does.** You add one line to your MCP server. From then on:
- Every tool call is written down: who asked, which assistant, which action, the details, whether it worked, how
  long it took.
- Card numbers, IBANs, emails, passwords and API keys are masked *inside your server*, before anything is stored.
- Each record is chained to the one before it with a cryptographic hash. If anyone edits or deletes a record later,
  the check names the exact one. An auditor can re-check the exported file with a 20-line script, without trusting us.
- Alerts tell you when an agent does something you care about: a refund over a limit, a risky action, repeated failures.
- A dashboard shows which actions agents use, which fail, and how sessions went.

**Who it is for.** Teams that let AI agents touch real money or real customer data: fintech, payments, lending,
finance operations, support teams with refund powers. Especially those who answer to auditors or regulators, or must
keep data in their own country.

**Is my data safe?**
- **You can run all of it yourself**, in your own cloud account and region: one Node service and a Postgres database.
  Then no tool-call data ever leaves your infrastructure.
- **Sensitive values are masked before they are stored**, in your own server process, and masked again by the
  collector. What it masks: fields named like passwords, tokens, secrets, keys, PINs and card codes; plus card
  numbers (Luhn-checked), IBANs and emails anywhere in the text. What it does *not* catch on its own: free text such
  as a customer's name or address in a field with an ordinary name. Add those field names with `redactKeys`
  (`redact_keys` in Python).
- **Your tools never break because of it.** If the collector is down, tool calls carry on and the events are dropped
  after three retries.
- **It is open source (MIT)**, so your security team can read every line.

**Does it make us compliant?** Not by itself, and no tool can honestly claim that. What it gives you is the
evidence auditors ask for. Standards such as PCI DSS (requirement 10, logging access to cardholder data),
SOC 2 and ISO 27001 expect a record of who accessed sensitive systems and what they did. An AI agent acting
through an MCP server is a new kind of access that most teams do not record yet. MCPLedger records it, masks it,
and makes tampering visible. You can also set how long records are kept (retention), for data-minimisation rules.

**What it is not.** It does not watch the AI's conversation or judge its answers (that is LLM observability, a
different product). It records the actions the agent took through your MCP server.

## What it does, technically

- **Every tool call recorded:** who asked (user and agent client), which tool, the arguments, the result,
  how long it took.
- **Personal data stays home:** passwords, tokens, keys, PINs, emails, card numbers (Luhn-checked) and IBANs are
  masked inside your server before anything is sent, and masked again by the collector.
- **Tamper-evident:** each event is hash-chained to the one before it. `GET /v1/verify` re-checks the whole chain
  and names the first edited or missing event. `GET /v1/export` gives the full log as JSON lines.
- **Analytics:** calls, failures, median and p95 latency per tool, top errors, sessions with their tools.
- **Self-hostable:** one Node service and Postgres.

## Use it in an MCP server

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { instrument } from "@mcpledger/sdk";

const server = new McpServer({ name: "payments-ops", version: "1.0.0" });
instrument(server, {
  apiKey: process.env.MCPLEDGER_KEY!,
  endpoint: "https://your-collector.example.com",
  identify: (extra) => extra.authInfo?.clientId, // optional: the end user behind the session
});
// register tools as usual
```

The SDK never throws into your server: if the collector is down, tools keep working and events are dropped
after three retries.

## Run the collector

```sh
npm install
npm run dev            # embedded Postgres in ./.pgdata, http://localhost:8787
# or with Postgres:
DATABASE_URL=postgres://... npm run dev
docker compose up      # Postgres + collector
```

On the first start it creates a project and prints its API key once (or uses `MCPLEDGER_BOOTSTRAP_KEY`).
Open http://localhost:8787 and log in with that key.

`npm run demo` sends a few sessions from a pretend payments-operations server (needs `MCPLEDGER_KEY`).

## Tests

```sh
npm test
```
