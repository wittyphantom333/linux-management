const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

jest.mock("../../src/utils/logger", () => ({
	info: jest.fn(),
	error: jest.fn(),
}));

const LogCleanup = require("../../src/services/automation/logCleanup");

const MB = 1024 * 1024;

describe("LogCleanup", () => {
	let dir;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "logcleanup-"));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	const lines = (n, prefix) =>
		Array.from({ length: n }, (_, i) => `${prefix}-${i}`).join("\n") + "\n";

	it("rotates oversized logs, keeping the newest whole lines", async () => {
		const big = path.join(dir, "combined.log");
		fs.writeFileSync(big, lines(200000, "line")); // ~2.3 MB
		const small = path.join(dir, "error.log");
		fs.writeFileSync(small, "keep me\n");

		const cleanup = new LogCleanup(null, {
			logsDir: dir,
			maxMb: 1,
			keepMb: 0.1,
		});
		const result = await cleanup.process();

		expect(result.filesRotated).toBe(1);
		expect(fs.statSync(big).size).toBe(0);
		expect(fs.readFileSync(small, "utf8")).toBe("keep me\n");

		const archive = fs.readFileSync(`${big}.1`, "utf8");
		expect(archive.length).toBeLessThanOrEqual(0.1 * MB);
		expect(archive.endsWith("line-199999\n")).toBe(true);
		expect(archive.split("\n")[0]).toMatch(/^line-\d+$/); // starts on a line boundary
	});

	it("keeps appending to the live file after truncation", async () => {
		const big = path.join(dir, "combined.log");
		fs.writeFileSync(big, lines(200000, "old"));
		const appender = fs.openSync(big, "a"); // like winston's stream

		await new LogCleanup(null, {
			logsDir: dir,
			maxMb: 1,
			keepMb: 0.1,
		}).process();
		fs.writeSync(appender, "new\n");
		fs.closeSync(appender);

		expect(fs.readFileSync(big, "utf8")).toBe("new\n");
	});

	it("is a no-op when the logs directory doesn't exist", async () => {
		const cleanup = new LogCleanup(null, {
			logsDir: path.join(dir, "missing"),
		});
		await expect(cleanup.process()).resolves.toMatchObject({ filesRotated: 0 });
	});
});
