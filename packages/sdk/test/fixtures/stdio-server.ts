// A stdio MCP server instrumented against AGENTTRAIL_ENDPOINT, for the exit-flush test.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { instrument } from "../../src/index.js";

const server = new McpServer({ name: "stdio-exit", version: "1" });
instrument(server, { apiKey: "exit-key", endpoint: process.env.AGENTTRAIL_ENDPOINT! });
server.tool("ping", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
if (process.env.KEEP_ALIVE) setInterval(() => {}, 1000); // a server with its own timers does not exit on stdin end
await server.connect(new StdioServerTransport());
