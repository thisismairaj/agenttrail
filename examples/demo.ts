// A pretend payments-operations MCP server, instrumented, driven by a few agent sessions.
// Run the collector first (npm run dev), then: AGENTTRAIL_KEY=<key> npm run demo
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { instrument } from "@agenttrail/sdk";

const key = process.env.AGENTTRAIL_KEY;
if (!key) throw new Error("set AGENTTRAIL_KEY to the project's API key");
const endpoint = process.env.AGENTTRAIL_ENDPOINT ?? "http://localhost:8787";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

async function session(user: string, clientName: string, calls: [string, Record<string, unknown>][]) {
  const server = new McpServer({ name: "payments-ops", version: "0.4.1" });
  const trail = instrument(server, { apiKey: key!, endpoint, identify: () => user, flushIntervalMs: 0 });
  server.tool("lookup_customer", { email: z.string() }, async ({ email }) => {
    await wait(20 + Math.random() * 40);
    return text(`customer C-1042 (${email}), KYC verified`);
  });
  server.tool("list_transactions", { customerId: z.string(), days: z.number() }, async ({ days }) => {
    await wait(60 + Math.random() * 120);
    return text(`${Math.round(days * 1.7)} transactions`);
  });
  server.tool("issue_refund", { transactionId: z.string(), amount: z.number(), reason: z.string() }, async ({ amount }) => {
    await wait(80 + Math.random() * 100);
    if (amount > 500) return { ...text(`refund of ${amount} needs a second approver (limit 500)`), isError: true };
    return text(`refund R-${Math.floor(Math.random() * 9000 + 1000)} queued`);
  });
  server.tool("freeze_card", { cardNumber: z.string(), reason: z.string() }, async () => {
    await wait(30);
    return text("card frozen");
  });
  server.tool("update_payout_iban", { merchantId: z.string(), iban: z.string() }, async () => {
    throw new Error("payout changes are blocked for agents");
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: clientName, version: "1.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  for (const [name, args] of calls) await client.callTool({ name, arguments: args });
  await trail.close();
}

await session("ops-sara", "claude-desktop", [
  ["lookup_customer", { email: "ali.raza@example.com" }],
  ["list_transactions", { customerId: "C-1042", days: 30 }],
  ["issue_refund", { transactionId: "T-88", amount: 120, reason: "duplicate charge" }],
]);
await session("ops-sara", "claude-desktop", [
  ["lookup_customer", { email: "noor@example.com" }],
  ["issue_refund", { transactionId: "T-91", amount: 900, reason: "chargeback" }],
  ["issue_refund", { transactionId: "T-91", amount: 450, reason: "partial chargeback" }],
]);
await session("support-omar", "cursor", [
  ["lookup_customer", { email: "hamza@example.com" }],
  ["freeze_card", { cardNumber: "4242 4242 4242 4242", reason: "reported stolen" }],
]);
await session("finance-bot", "internal-agent", [
  ["list_transactions", { customerId: "C-2001", days: 7 }],
  ["update_payout_iban", { merchantId: "M-7", iban: "PK36SCBL0000001123456702" }],
]);
await session("support-omar", "cursor", [
  ["list_transactions", { customerId: "C-1042", days: 90 }],
  ["issue_refund", { transactionId: "T-102", amount: 60, reason: "late delivery" }],
]);
console.log("demo sessions sent");
