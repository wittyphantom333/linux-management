/**
 * Read the agent version from its "Monux Agent vX.Y.Z" banner.
 *
 * When the server can't execute a binary (e.g. Windows .exe on Linux) it scans
 * the raw bytes. The linker packs string literals back to back, so pre-1.6.15
 * binaries can have digits from an unrelated literal directly after the
 * banner (seen: "Monux Agent v1.6.14" + "2006" -> "1.6.142006"), which made
 * every Windows agent think an update was always available.
 */

// Trailing junk digits can't be told apart syntactically ("1.6.142006-01" is
// a valid-looking version), so only trust a banner with an explicit
// terminator: the " for package monitoring" suffix (1.6.15+) or a line end
// (help/version output).
const TERMINATED =
	/Monux Agent v(\d+\.\d+\.\d+)(?= for package monitoring|\r?\n|$)/i;
const LOOSE = /Monux Agent v(\d+\.\d+\.\d+)/i;

/**
 * @param {string} text Binary contents (latin1) or command output
 * @param {string|null} [knownVersion] Version the server already trusts for
 *   this release (e.g. from executing the native binary); used only to
 *   disambiguate a banner that runs into trailing digits.
 * @returns {string|null}
 */
function parseAgentBannerVersion(text, knownVersion = null) {
	if (!text) return null;
	const terminated = text.match(TERMINATED);
	if (terminated) return terminated[1];

	const loose = text.match(LOOSE);
	const known = knownVersion ? String(knownVersion).replace(/^v/, "") : null;
	if (loose && known && loose[1].startsWith(known)) return known;
	return null;
}

module.exports = { parseAgentBannerVersion };
