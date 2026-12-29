const path = require("path");
const { execFile } = require("child_process");
const logger = require("../utils/logger");
const { getPrismaClient } = require("../config/prisma");

const prisma = getPrismaClient();

const VF_URL = (
	process.env.VF_API_URL || "https://dash.zedhosting.gg/api/v1"
).replace(/\/$/, "");
const VF_TOKEN = process.env.VF_API_TOKEN || "";
const HYPERV_HOST = process.env.HYPERV_HOST || "";
const ENABLED = process.env.VM_INVENTORY_ENABLED !== "false";
const INTERVAL_MS =
	Math.max(5, parseInt(process.env.VM_INVENTORY_INTERVAL_MIN || "15", 10)) *
	60 *
	1000;

const HYPERV_SCRIPT = path.join(
	__dirname,
	"..",
	"..",
	"scripts",
	"vm_hyperv.py",
);

// hypervisorId -> PatchMon host IP (so VF VMs attach to the right host page)
const VF_HYPERVISOR_HOST_MAP = Object.fromEntries(
	(process.env.VF_HYPERVISOR_HOST_MAP || "")
		.split(",")
		.map((p) => p.split(":"))
		.filter((kv) => kv.length === 2 && kv[0] && kv[1]),
);

function normState(s) {
	if (s === null || s === undefined) return "unknown";
	const t = String(s).toLowerCase();
	if (t.startsWith("run")) return "running";
	if (t.startsWith("off") || t.startsWith("stop")) return "stopped";
	if (t.startsWith("paus") || t.startsWith("saved") || t.startsWith("susp"))
		return "paused";
	return t;
}

async function mapLimit(items, limit, fn) {
	const out = new Array(items.length);
	let i = 0;
	async function worker() {
		while (i < items.length) {
			const idx = i++;
			try {
				out[idx] = await fn(items[idx], idx);
			} catch {
				out[idx] = null;
			}
		}
	}
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, worker),
	);
	return out;
}

function vfHeaders() {
	return { Authorization: `Bearer ${VF_TOKEN}`, Accept: "application/json" };
}

async function vfFetchAllServers() {
	let page = 1;
	let last = 1;
	let all = [];
	do {
		const r = await fetch(`${VF_URL}/servers?results=200&page=${page}`, {
			headers: vfHeaders(),
		});
		if (!r.ok) throw new Error(`VirtFusion list HTTP ${r.status}`);
		const j = await r.json();
		all = all.concat(Array.isArray(j.data) ? j.data : []);
		last = Number(j.last_page) || 1;
		page++;
	} while (page <= last && page <= 50);
	return all;
}

async function collectVirtFusion() {
	if (!VF_TOKEN) {
		logger.warn("vm-inventory: VF_API_TOKEN not set, skipping virtfusion");
		return [];
	}
	const servers = await vfFetchAllServers();

	const details = await mapLimit(servers, 8, async (s) => {
		try {
			const r = await fetch(`${VF_URL}/servers/${s.id}?remoteState=true`, {
				headers: vfHeaders(),
			});
			if (!r.ok) return {};
			const j = await r.json();
			const d = (j && j.data) || {};
			const res = (d.settings && d.settings.resources) || {};
			const iface =
				(d.network && d.network.interfaces && d.network.interfaces[0]) || {};
			const ipv4 = (iface.ipv4 && iface.ipv4[0]) || {};
			const ip = ipv4.address || null;
			const osName =
				(d.os && d.os.templateName) ||
				(d.qemuAgent && d.qemuAgent.os && d.qemuAgent.os.name) ||
				null;
			return {
				state: normState(d.remoteState ? d.remoteState.state : "unknown"),
				vcpu: res.cpuCores != null ? Number(res.cpuCores) : null,
				ram_mb: res.memory != null ? Number(res.memory) : null,
				ip,
				os: osName,
			};
		} catch {
			return {};
		}
	});

	return servers.map((s, idx) => {
		const det = details[idx] || {};
		return {
			id: `virtfusion:${s.id}`,
			source: "virtfusion",
			host:
				VF_HYPERVISOR_HOST_MAP[s.hypervisorId] ||
				`hypervisor-${s.hypervisorId}`,
			name: s.name,
			uuid: s.uuid || null,
			state: det.state || "unknown",
			vcpu: det.vcpu != null ? det.vcpu : null,
			ram_mb: det.ram_mb != null ? det.ram_mb : null,
			ip: det.ip || null,
			os: det.os || null,
			meta: JSON.stringify({
				hypervisorId: s.hypervisorId,
				owner: s.owner,
				suspended: s.suspended,
				protected: s.protected,
			}),
		};
	});
}

function collectHyperV() {
	return new Promise((resolve) => {
		if (!HYPERV_HOST) {
			logger.warn("vm-inventory: HYPERV_HOST not set, skipping hyperv");
			return resolve([]);
		}
		const env = {
			...process.env,
			HYPERV_TRANSPORT: process.env.HYPERV_TRANSPORT || "basic",
		};
		execFile(
			"python3",
			[HYPERV_SCRIPT],
			{ env, timeout: 90000 },
			(err, stdout, stderr) => {
				if (err) {
					logger.warn(
						`vm-inventory: hyperv collect failed: ${(stderr || err.message).slice(0, 200)}`,
					);
					return resolve([]);
				}
				let rows = [];
				try {
					rows = JSON.parse(stdout.trim() || "[]");
				} catch (e) {
					logger.warn(`vm-inventory: hyperv parse failed: ${e.message}`);
					return resolve([]);
				}
				if (!Array.isArray(rows)) rows = [rows];
				resolve(
					rows.map((v) => ({
						id: `hyperv:${v.Id}`,
						source: "hyperv",
						host: HYPERV_HOST,
						name: v.Name,
						uuid: v.Id || null,
						state: normState(v.State),
						vcpu: v.vCPU == null ? null : v.vCPU,
						ram_mb: v.MemMB == null ? null : v.MemMB,
						ip: typeof v.IP === "string" && v.IP ? v.IP : null,
						os: null,
						meta: JSON.stringify({ generation: v.Gen }),
					})),
				);
			},
		);
	});
}

async function upsertRows(rows) {
	let n = 0;
	for (const r of rows) {
		await prisma.$executeRaw`
			INSERT INTO vm_inventory (id, source, host, name, uuid, state, vcpu, ram_mb, ip, os, meta, last_seen, updated_at)
			VALUES (${r.id}, ${r.source}, ${r.host}, ${r.name}, ${r.uuid}, ${r.state}, ${r.vcpu}, ${r.ram_mb}, ${r.ip}, ${r.os}, ${r.meta}::jsonb, now(), now())
			ON CONFLICT (id) DO UPDATE SET
				host = EXCLUDED.host, name = EXCLUDED.name, uuid = EXCLUDED.uuid, state = EXCLUDED.state,
				vcpu = EXCLUDED.vcpu, ram_mb = EXCLUDED.ram_mb, ip = EXCLUDED.ip, os = EXCLUDED.os,
				meta = EXCLUDED.meta, last_seen = now(), updated_at = now()`;
		n++;
	}
	return n;
}

async function collectAll() {
	const summary = { virtfusion: 0, hyperv: 0, errors: [] };
	const jobs = [
		collectVirtFusion()
			.then(async (rows) => {
				summary.virtfusion = await upsertRows(rows);
			})
			.catch((e) => summary.errors.push(`virtfusion: ${e.message}`)),
		collectHyperV()
			.then(async (rows) => {
				summary.hyperv = await upsertRows(rows);
			})
			.catch((e) => summary.errors.push(`hyperv: ${e.message}`)),
	];
	await Promise.all(jobs);
	try {
		await prisma.$executeRaw`DELETE FROM vm_inventory WHERE last_seen < now() - interval '7 days'`;
	} catch (e) {
		summary.errors.push(`prune: ${e.message}`);
	}
	logger.info(
		`vm-inventory: collected virtfusion=${summary.virtfusion} hyperv=${summary.hyperv} errors=${summary.errors.length}`,
	);
	return summary;
}

let started = false;
function startScheduler() {
	if (!ENABLED || started) return;
	started = true;
	setTimeout(() => {
		collectAll().catch((e) =>
			logger.warn(`vm-inventory initial collect: ${e.message}`),
		);
	}, 15000);
	setInterval(() => {
		collectAll().catch((e) =>
			logger.warn(`vm-inventory scheduled collect: ${e.message}`),
		);
	}, INTERVAL_MS);
	logger.info(
		`vm-inventory: scheduler started (every ${INTERVAL_MS / 60000} min)`,
	);
}

module.exports = { collectAll, startScheduler };
