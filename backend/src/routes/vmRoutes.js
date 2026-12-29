const express = require("express");
const logger = require("../utils/logger");
const { authenticateToken } = require("../middleware/auth");
const { getPrismaClient } = require("../config/prisma");
const { collectAll } = require("../services/vmInventoryCollector");

const prisma = getPrismaClient();
const router = express.Router();

// GET /api/v1/vms/summary - counts by source/state
router.get("/summary", authenticateToken, async (_req, res) => {
	try {
		const bySource = await prisma.$queryRaw`
			SELECT source, state, count(*)::int AS n
			FROM vm_inventory GROUP BY source, state ORDER BY source, state`;
		const total =
			await prisma.$queryRaw`SELECT count(*)::int AS n FROM vm_inventory`;
		res.json({ total: total[0]?.n || 0, bySource });
	} catch (e) {
		logger.error(`vms summary: ${e.message}`);
		res.status(500).json({ error: "Failed to load VM summary" });
	}
});

// GET /api/v1/vms - list with optional filters; joins PatchMon hosts by IP
router.get("/", authenticateToken, async (req, res) => {
	try {
		const page = Math.max(1, parseInt(req.query.page, 10) || 1);
		const limit = Math.min(
			200,
			Math.max(1, parseInt(req.query.limit, 10) || 100),
		);
		const skip = (page - 1) * limit;
		const source = req.query.source || null;
		const host = req.query.host || null;
		const state = req.query.state || null;
		const search = req.query.search ? `%${req.query.search}%` : null;

		const rows = await prisma.$queryRaw`
			SELECT v.id, v.source, v.host, v.name, v.uuid, v.state, v.vcpu, v.ram_mb, v.ip, v.os, v.meta, v.last_seen,
			       h.id AS patchmon_host_id, h.friendly_name AS patchmon_host_name
			FROM vm_inventory v
			LEFT JOIN hosts h ON h.ip = v.ip
			WHERE (${source}::text IS NULL OR v.source = ${source})
			  AND (${host}::text IS NULL OR v.host = ${host})
			  AND (${state}::text IS NULL OR v.state = ${state})
			  AND (${search}::text IS NULL OR v.name ILIKE ${search} OR v.ip ILIKE ${search})
			ORDER BY v.source, v.host, v.name
			LIMIT ${limit} OFFSET ${skip}`;
		const cnt = await prisma.$queryRaw`
			SELECT count(*)::int AS n FROM vm_inventory v
			WHERE (${source}::text IS NULL OR v.source = ${source})
			  AND (${host}::text IS NULL OR v.host = ${host})
			  AND (${state}::text IS NULL OR v.state = ${state})
			  AND (${search}::text IS NULL OR v.name ILIKE ${search} OR v.ip ILIKE ${search})`;
		res.json({ data: rows, total: cnt[0]?.n || 0, page, limit });
	} catch (e) {
		logger.error(`vms list: ${e.message}`);
		res.status(500).json({ error: "Failed to list VMs" });
	}
});

// POST /api/v1/vms/collect - trigger a manual collection
router.post("/collect", authenticateToken, async (_req, res) => {
	try {
		const summary = await collectAll();
		res.json({ ok: true, ...summary });
	} catch (e) {
		logger.error(`vms collect: ${e.message}`);
		res.status(500).json({ error: "Collection failed" });
	}
});

// DELETE /api/v1/vms/:id
router.delete("/:id", authenticateToken, async (req, res) => {
	try {
		await prisma.$executeRaw`DELETE FROM vm_inventory WHERE id = ${req.params.id}`;
		res.json({ ok: true });
	} catch (e) {
		logger.error(`vms delete: ${e.message}`);
		res.status(500).json({ error: "Delete failed" });
	}
});

module.exports = router;
