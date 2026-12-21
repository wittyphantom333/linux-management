/**
 * PatchMon MCP server — local stdio entry point.
 *
 * Prefer the remote endpoint instead: the backend serves the same tools over
 * Streamable HTTP at `<PATCHMON_URL>/api/v1/mcp` (Bearer pmk_ key), so clients
 * don't need to run this file. This wrapper remains for stdio-only clients.
 *
 * Environment variables:
 *   PATCHMON_URL       = base URL of your PatchMon server (default: http://localhost:3000)
 *   PATCHMON_API_KEY   = your API key from Settings → API Keys
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPatchmonMcpServer } from "./tools.js";

const BASE_URL = process.env.PATCHMON_URL || "http://localhost:3000";
const API_KEY = process.env.PATCHMON_API_KEY;

// Allow self-signed certs for local dev
if (
	BASE_URL.startsWith("http://localhost") ||
	BASE_URL.startsWith("http://127.0.0.1")
) {
	process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
}

if (!API_KEY) {
	console.error("PATCHMON MCP: missing PATCHMON_API_KEY environment variable");
	console.error("  Create one in PatchMon: Settings → API Keys");
	console.error(
		"  Or skip this script entirely and use the remote endpoint: <PATCHMON_URL>/api/v1/mcp",
	);
	process.exit(1);
}

async function main() {
	const server = createPatchmonMcpServer({
		baseUrl: BASE_URL,
		apiKey: API_KEY,
		userAgent: "patchmon-mcp-stdio",
	});

	console.error("PatchMon MCP server (stdio) starting...");
	console.error(`  URL: ${BASE_URL}`);
	console.error(`  Key: ${API_KEY.substring(0, 8)}...${API_KEY.slice(-4)}`);

	await server.connect(new StdioServerTransport());
}

main().catch((err) => {
	console.error("PATCHMON MCP fatal:", err.message);
	process.exit(1);
});
