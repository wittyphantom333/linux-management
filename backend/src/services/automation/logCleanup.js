const fs = require("node:fs/promises");
const path = require("node:path");
const logger = require("../../utils/logger");

const MB = 1024 * 1024;

/**
 * Log Cleanup Automation
 *
 * Winston writes logs/combined.log and logs/error.log with no rotation, so
 * they grow without bound. Any *.log file over LOG_ROTATE_MAX_MB is rotated:
 * its most recent LOG_ROTATE_KEEP_MB is kept in "<file>.1" (replacing the
 * previous one) and the live file is truncated in place. Winston appends with
 * O_APPEND, so it keeps writing to the truncated file without a restart.
 */
class LogCleanup {
	constructor(queueManager, options = {}) {
		this.queueManager = queueManager;
		this.queueName = "log-cleanup";
		// Same base winston resolves its relative "logs/..." filenames against
		this.logsDir = options.logsDir || path.resolve(process.cwd(), "logs");
		this.maxBytes = Math.floor(
			(options.maxMb ?? (Number(process.env.LOG_ROTATE_MAX_MB) || 100)) * MB,
		);
		this.keepBytes = Math.floor(
			(options.keepMb ?? (Number(process.env.LOG_ROTATE_KEEP_MB) || 20)) * MB,
		);
	}

	async rotate(filePath, size) {
		const keep = Math.min(size, this.keepBytes);
		const buf = Buffer.alloc(keep);
		const fh = await fs.open(filePath, "r");
		try {
			await fh.read(buf, 0, keep, size - keep);
		} finally {
			await fh.close();
		}
		// Start the archive on a line boundary
		const firstNewline = keep < size ? buf.indexOf(10) : -1;
		const tail = firstNewline >= 0 ? buf.subarray(firstNewline + 1) : buf;
		await fs.writeFile(`${filePath}.1`, tail);
		await fs.truncate(filePath, 0);
		return tail.length;
	}

	async process(_job) {
		const startTime = Date.now();
		logger.info("🧹 Starting log cleanup...");

		let entries;
		try {
			entries = await fs.readdir(this.logsDir);
		} catch (error) {
			if (error.code === "ENOENT") {
				return { success: true, filesRotated: 0, bytesFreed: 0 };
			}
			throw error;
		}

		const rotated = [];
		let bytesFreed = 0;
		for (const name of entries.filter((n) => n.endsWith(".log"))) {
			const filePath = path.join(this.logsDir, name);
			try {
				const { size } = await fs.stat(filePath);
				if (size <= this.maxBytes) continue;
				const kept = await this.rotate(filePath, size);
				bytesFreed += size - kept;
				rotated.push({ file: name, sizeBefore: size, keptBytes: kept });
			} catch (error) {
				logger.error(`❌ Log cleanup failed for ${name}:`, error.message);
			}
		}

		const executionTime = Date.now() - startTime;
		logger.info(
			`✅ Log cleanup completed in ${executionTime}ms - rotated ${rotated.length} file(s), freed ${(bytesFreed / MB).toFixed(1)} MB`,
		);
		return {
			success: true,
			filesRotated: rotated.length,
			bytesFreed,
			rotated,
			executionTime,
		};
	}

	/**
	 * Schedule recurring log cleanup (daily at 4 AM)
	 */
	async schedule() {
		const job = await this.queueManager.queues[this.queueName].add(
			"log-cleanup",
			{},
			{
				repeat: { cron: "0 4 * * *" },
				jobId: "log-cleanup-recurring",
			},
		);
		logger.info("✅ Log cleanup scheduled");
		return job;
	}

	async triggerManual() {
		const job = await this.queueManager.queues[this.queueName].add(
			"log-cleanup-manual",
			{},
			{ priority: 1 },
		);
		logger.info("✅ Manual log cleanup triggered");
		return job;
	}
}

module.exports = LogCleanup;
