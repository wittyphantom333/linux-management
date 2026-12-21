/**
 * Remote MCP endpoint (Streamable HTTP, stateless).
 *
 *   POST /api/v1/mcp   Authorization: Bearer pmk_...
 *
 * Lets MCP clients connect by URL — no local `node server.js` required.
 * Each request builds a fresh MCP server bound to the caller's API key; the
 * tools call this backend's REST API over loopback with that same key, so the
 * key owner's role/permissions are enforced exactly as for direct API calls.
 */

const express = require("express");
const logger = require("../utils/logger");
const {
	authenticateApiKey,
	isApiKeyFormat,
} = require("../middleware/apiKeyAuth");

const router = express.Router();

const INTERNAL_API_URL =
	process.env.MCP_INTERNAL_API_URL ||
	`http://127.0.0.1:${process.env.PORT || 3001}`;

// ESM-only modules (tool factory lives in an ESM package); load once, lazily.
let modulesPromise;
function loadMcpModules() {
	if (!modulesPromise) {
		modulesPromise = import("../mcp/tools.js");
		modulesPromise.catch(() => {
			modulesPromise = undefined;
		});
	}
	return modulesPromise;
}

function jsonRpcError(res, status, code, message) {
	return res.status(status).json({
		jsonrpc: "2.0",
		error: { code, message },
		id: null,
	});
}

function publicBaseUrl(req) {
	if (process.env.MCP_PUBLIC_URL) return process.env.MCP_PUBLIC_URL;
	const proto = (req.get("x-forwarded-proto") || req.protocol || "http")
		.split(",")[0]
		.trim();
	const host = req.get("x-forwarded-host") || req.get("host");
	return `${proto}://${host}`;
}

router.post("/", async (req, res) => {
	const token = req.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
	if (!isApiKeyFormat(token)) {
		res.set("WWW-Authenticate", 'Bearer realm="patchmon-mcp"');
		return jsonRpcError(
			res,
			401,
			-32001,
			"Missing API key. Send 'Authorization: Bearer pmk_...'",
		);
	}

	let auth;
	try {
		auth = await authenticateApiKey(token);
	} catch (err) {
		logger.error("MCP: API key validation failed", err);
		return jsonRpcError(res, 500, -32603, "Internal server error");
	}
	if (!auth.ok) {
		res.set(
			"WWW-Authenticate",
			'Bearer realm="patchmon-mcp", error="invalid_token"',
		);
		return jsonRpcError(res, 401, -32001, auth.reason || "Invalid API key");
	}

	try {
		const { createPatchmonMcpServer, StreamableHTTPServerTransport } =
			await loadMcpModules();

		const server = createPatchmonMcpServer({
			baseUrl: INTERNAL_API_URL,
			apiKey: token,
			publicUrl: publicBaseUrl(req),
			userAgent: "patchmon-mcp-http",
		});
		const transport = new StreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		res.on("close", () => {
			transport.close();
			server.close();
		});

		await server.connect(transport);
		await transport.handleRequest(req, res, req.body);
	} catch (err) {
		logger.error("MCP: request handling failed", err);
		if (!res.headersSent) {
			jsonRpcError(res, 500, -32603, "Internal server error");
		}
	}
});

// Stateless server: no SSE stream (GET) or session teardown (DELETE).
router.all("/", (_req, res) => {
	res.set("Allow", "POST");
	return jsonRpcError(res, 405, -32000, "Method not allowed.");
});

module.exports = router;
