const {
	parseAgentBannerVersion,
} = require("../../src/utils/agentBinaryVersion");

describe("parseAgentBannerVersion", () => {
	// Real layout seen in the v1.6.14 Windows binary: banner packed against "2006"
	const packed = "\x00\x00Monux Agent v1.6.142006-01-02T15:04:05\x00";

	it("does not swallow digits packed after the banner", () => {
		expect(parseAgentBannerVersion(packed)).toBeNull();
	});

	it("resolves a packed banner using the known release version", () => {
		expect(parseAgentBannerVersion(packed, "1.6.14")).toBe("1.6.14");
		expect(parseAgentBannerVersion(packed, "v1.6.14")).toBe("1.6.14");
	});

	it("ignores a known version the banner doesn't start with", () => {
		expect(parseAgentBannerVersion(packed, "1.7.0")).toBeNull();
	});

	it("reads terminated banners (1.6.15+ and --help output)", () => {
		expect(
			parseAgentBannerVersion("Monux Agent v1.6.15 for package monitoring"),
		).toBe("1.6.15");
		expect(parseAgentBannerVersion("Monux Agent v1.6.14\n\nA monitoring")).toBe(
			"1.6.14",
		);
	});
});
