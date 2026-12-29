import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import {
	Calendar,
	ChevronLeft,
	ChevronRight,
	RefreshCw,
	Shield,
	ShieldAlert,
	ShieldCheck,
	ShieldX,
	Sparkles,
	X,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { complianceAPI } from "../../utils/complianceApi";

const SEVERITY_COLORS = {
	critical: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300",
	high: "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300",
	medium:
		"bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300",
	low: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300",
	unknown:
		"bg-secondary-100 text-secondary-600 dark:bg-secondary-700 dark:text-secondary-400",
};

const LIMIT = 25;

const normalize_status_display = (status) => {
	if (!status) return "—";
	const s = String(status).toLowerCase();
	if (["fail", "failed", "failure"].includes(s)) return "Fail";
	if (["pass", "passed"].includes(s)) return "Pass";
	if (["warn", "warning", "warned"].includes(s)) return "Warn";
	if (["skip", "skipped", "notapplicable", "not_applicable"].includes(s))
		return "N/A";
	return status;
};

const get_status_icon = (status) => {
	const s = String(status).toLowerCase();
	if (["fail", "failed", "failure"].includes(s))
		return <ShieldX className="h-4 w-4 text-red-500" title="Failed" />;
	if (["warn", "warning", "warned"].includes(s))
		return <ShieldAlert className="h-4 w-4 text-yellow-500" title="Warning" />;
	if (["pass", "passed"].includes(s))
		return <ShieldCheck className="h-4 w-4 text-green-500" title="Passed" />;
	return <Shield className="h-4 w-4 text-secondary-400" title="N/A" />;
};

const HostComplianceDetail = ({ hostId }) => {
	const [status_filter, set_status_filter] = useState("");
	const [severity_filter, set_severity_filter] = useState("");
	const [page, set_page] = useState(0);

	// AI-assisted remediation (Tier 2): plan preview -> apply
	const [ai_open, set_ai_open] = useState(false);
	const [ai_loading, set_ai_loading] = useState(false);
	const [ai_applying, set_ai_applying] = useState(false);
	const [ai_plan, set_ai_plan] = useState(null);
	const [ai_error, set_ai_error] = useState(null);
	// Per-rule supervised apply (for AI-skipped rules the human approves)
	const [rule_applying, set_rule_applying] = useState(null); // rule_id in flight
	const [applied_rules, set_applied_rules] = useState({}); // rule_id -> true

	const apply_single_rule = async (rule_id) => {
		set_rule_applying(rule_id);
		try {
			await complianceAPI.remediateRule(hostId, rule_id);
			set_applied_rules((prev) => ({ ...prev, [rule_id]: true }));
		} catch (e) {
			set_ai_error(e.response?.data?.error || e.message || "Apply failed");
		} finally {
			set_rule_applying(null);
		}
	};

	const run_ai_triage = async () => {
		set_ai_open(true);
		set_ai_loading(true);
		set_ai_error(null);
		set_ai_plan(null);
		try {
			const data = await complianceAPI.aiRemediate(hostId, { apply: false });
			set_ai_plan(data);
		} catch (e) {
			set_ai_error(e.response?.data?.error || e.message || "AI triage failed");
		} finally {
			set_ai_loading(false);
		}
	};

	const apply_ai_remediation = async () => {
		set_ai_applying(true);
		set_ai_error(null);
		try {
			const data = await complianceAPI.aiRemediate(hostId, { apply: true });
			set_ai_plan(data);
		} catch (e) {
			set_ai_error(e.response?.data?.error || e.message || "Apply failed");
		} finally {
			set_ai_applying(false);
		}
	};

	const { data: latest_scan, isLoading: scan_loading } = useQuery({
		queryKey: ["compliance-latest", hostId],
		queryFn: async () => {
			try {
				const res = await complianceAPI.getLatestScan(hostId);
				return res.data;
			} catch (e) {
				if (e.response?.status === 404) return null;
				throw e;
			}
		},
		enabled: !!hostId,
		staleTime: 30 * 1000,
		refetchOnWindowFocus: false,
		retry: false,
	});

	const scan_id = latest_scan?.id;
	const { data: scan_results_data, isLoading: results_loading } = useQuery({
		queryKey: [
			"compliance-scan-results",
			scan_id,
			page,
			status_filter,
			severity_filter,
		],
		queryFn: () =>
			complianceAPI.getScanResults(scan_id, {
				limit: LIMIT,
				offset: page * LIMIT,
				...(status_filter ? { status: status_filter } : {}),
				...(severity_filter ? { severity: severity_filter } : {}),
			}),
		enabled: !!scan_id,
		staleTime: 60 * 1000,
		refetchOnWindowFocus: false,
	});

	const results = scan_results_data?.results ?? [];
	const pagination = scan_results_data?.pagination ?? {};
	const total = pagination.total ?? 0;
	const total_pages = Math.ceil(total / LIMIT);

	const passed = latest_scan?.passed ?? 0;
	const failed = latest_scan?.failed ?? 0;
	const warnings_count = latest_scan?.warnings ?? 0;
	const na_count =
		(latest_scan?.skipped ?? 0) + (latest_scan?.not_applicable ?? 0);
	const completed_at = latest_scan?.completed_at
		? new Date(latest_scan.completed_at)
		: null;
	const profile_type = latest_scan?.compliance_profiles?.type;
	const profile_label =
		profile_type === "docker-bench" ? "Docker Bench" : "OpenSCAP";

	if (scan_loading) {
		return (
			<div className="flex items-center justify-center py-12">
				<RefreshCw className="h-8 w-8 animate-spin text-secondary-400" />
			</div>
		);
	}

	return (
		<div className="space-y-6">
			{/* 5 summary cards — click to filter the rule results table below */}
			<div className="grid grid-cols-2 lg:grid-cols-5 gap-4 mb-6">
				<button
					type="button"
					onClick={() => {
						set_status_filter(status_filter === "pass" ? "" : "pass");
						set_page(0);
					}}
					className={`card p-4 text-left transition-shadow ${status_filter === "pass" ? "ring-2 ring-green-500" : "hover:ring-2 hover:ring-green-500/40"}`}
					title="Filter to passing rules"
				>
					<div className="flex items-center">
						<div className="flex-shrink-0">
							<ShieldCheck className="h-5 w-5 text-green-600 mr-2" />
						</div>
						<div className="w-0 flex-1">
							<p className="text-sm text-secondary-500 dark:text-white">
								Passed rules
							</p>
							<p className="text-xl font-semibold text-secondary-900 dark:text-white">
								{passed}
							</p>
						</div>
					</div>
				</button>
				<button
					type="button"
					onClick={() => {
						set_status_filter(status_filter === "fail" ? "" : "fail");
						set_page(0);
					}}
					className={`card p-4 text-left transition-shadow ${status_filter === "fail" ? "ring-2 ring-red-500" : "hover:ring-2 hover:ring-red-500/40"}`}
					title="Filter to failing rules"
				>
					<div className="flex items-center">
						<div className="flex-shrink-0">
							<ShieldX className="h-5 w-5 text-red-600 mr-2" />
						</div>
						<div className="w-0 flex-1">
							<p className="text-sm text-secondary-500 dark:text-white">
								Failed
							</p>
							<p className="text-xl font-semibold text-secondary-900 dark:text-white">
								{failed}
							</p>
						</div>
					</div>
				</button>
				<button
					type="button"
					onClick={() => {
						set_status_filter(status_filter === "warn" ? "" : "warn");
						set_page(0);
					}}
					className={`card p-4 text-left transition-shadow ${status_filter === "warn" ? "ring-2 ring-yellow-500" : "hover:ring-2 hover:ring-yellow-500/40"}`}
					title="Filter to warning rules"
				>
					<div className="flex items-center">
						<div className="flex-shrink-0">
							<ShieldAlert className="h-5 w-5 text-yellow-600 mr-2" />
						</div>
						<div className="w-0 flex-1">
							<p className="text-sm text-secondary-500 dark:text-white">
								Warning
							</p>
							<p className="text-xl font-semibold text-secondary-900 dark:text-white">
								{warnings_count}
							</p>
						</div>
					</div>
				</button>
				<button
					type="button"
					onClick={() => {
						set_status_filter(status_filter === "skipped" ? "" : "skipped");
						set_page(0);
					}}
					className={`card p-4 text-left transition-shadow ${status_filter === "skipped" ? "ring-2 ring-secondary-500" : "hover:ring-2 hover:ring-secondary-500/40"}`}
					title="Filter to skipped/N/A rules"
				>
					<div className="flex items-center">
						<div className="flex-shrink-0">
							<Shield className="h-5 w-5 text-secondary-500 dark:text-secondary-400 mr-2" />
						</div>
						<div className="w-0 flex-1">
							<p className="text-sm text-secondary-500 dark:text-white">N/A</p>
							<p className="text-xl font-semibold text-secondary-900 dark:text-white">
								{na_count}
							</p>
						</div>
					</div>
				</button>
				<div className="card p-4">
					<div className="flex items-center">
						<div className="flex-shrink-0">
							<Calendar className="h-5 w-5 text-primary-600 mr-2" />
						</div>
						<div className="w-0 flex-1">
							<p className="text-sm text-secondary-500 dark:text-white">
								Last scan
							</p>
							<p className="text-xl font-semibold text-secondary-900 dark:text-white">
								{completed_at
									? formatDistanceToNow(completed_at, { addSuffix: true })
									: "No scan yet"}
							</p>
							{completed_at && (
								<p className="mt-0.5 text-xs text-secondary-500 dark:text-secondary-400 font-normal">
									{completed_at.toLocaleString()}
								</p>
							)}
						</div>
					</div>
				</div>
			</div>

			{/* AI-assisted remediation action */}
			<div className="flex items-center justify-end -mt-2">
				<button
					type="button"
					onClick={run_ai_triage}
					disabled={failed === 0}
					title={
						failed === 0
							? "No failed rules to remediate"
							: "Ask the AI which failed rules are safe to auto-fix, then apply"
					}
					className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40 disabled:cursor-not-allowed"
				>
					<Sparkles className="h-4 w-4" />
					AI Remediate
				</button>
			</div>

			{/* Rule results - card and table match /hosts and /docker */}
			<div className="card flex-1 flex flex-col overflow-hidden min-h-0">
				<div className="border-b border-secondary-200 dark:border-secondary-600 px-4 py-3">
					<h2 className="text-lg font-semibold text-secondary-900 dark:text-white">
						Rule results
					</h2>
					<p className="text-sm text-secondary-500 dark:text-secondary-400 mt-0.5">
						Results for this host from the latest scan
						{profile_label ? ` (${profile_label})` : ""}
					</p>
				</div>

				{!scan_id ? (
					<div className="p-12 text-center">
						<Shield className="h-12 w-12 text-secondary-400 mx-auto mb-3" />
						<p className="text-secondary-600 dark:text-secondary-400">
							No scan yet. Run a compliance scan from the main Compliance page
							to see results here.
						</p>
						<Link
							to="/compliance"
							className="inline-flex items-center gap-2 mt-4 text-sm font-medium text-primary-600 hover:text-primary-900 dark:text-primary-400 dark:hover:text-primary-300"
						>
							Go to Compliance
						</Link>
					</div>
				) : (
					<>
						{/* Filters - match Docker filter row */}
						<div className="p-4 border-b border-secondary-200 dark:border-secondary-600 flex flex-wrap items-center gap-4">
							<select
								value={status_filter}
								onChange={(e) => {
									set_status_filter(e.target.value);
									set_page(0);
								}}
								className="block w-full sm:w-48 pl-3 pr-10 py-2 text-base border border-secondary-300 dark:border-secondary-600 rounded-md bg-white dark:bg-secondary-700 text-secondary-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 sm:text-sm"
							>
								<option value="">All statuses</option>
								<option value="fail">Failed</option>
								<option value="warn">Warning</option>
								<option value="pass">Passed</option>
								<option value="skipped">N/A</option>
							</select>
							<select
								value={severity_filter}
								onChange={(e) => {
									set_severity_filter(e.target.value);
									set_page(0);
								}}
								className="block w-full sm:w-48 pl-3 pr-10 py-2 text-base border border-secondary-300 dark:border-secondary-600 rounded-md bg-white dark:bg-secondary-700 text-secondary-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 sm:text-sm"
							>
								<option value="">All severities</option>
								<option value="critical">Critical</option>
								<option value="high">High</option>
								<option value="medium">Medium</option>
								<option value="low">Low</option>
								<option value="unknown">Unknown</option>
							</select>
							{results_loading && (
								<RefreshCw className="h-4 w-4 text-secondary-400 animate-spin" />
							)}
						</div>

						{results_loading && results.length === 0 ? (
							<div className="flex items-center justify-center py-12">
								<RefreshCw className="h-6 w-6 animate-spin text-secondary-400" />
							</div>
						) : results.length === 0 ? (
							<div className="p-8 text-center text-secondary-500 dark:text-secondary-400">
								{total === 0 && !status_filter && !severity_filter ? (
									<>
										<p className="font-medium text-secondary-700 dark:text-secondary-300">
											This scan has no rule results.
										</p>
										<p className="mt-2 text-sm">
											Either the agent did not send a{" "}
											<code className="rounded bg-secondary-200 dark:bg-secondary-600 px-1">
												results
											</code>{" "}
											array in its scan payload, or the backend could not store
											them. Check agent and server logs when the scan was
											submitted for the cause.
										</p>
									</>
								) : (
									"No rules match the current filters."
								)}
							</div>
						) : (
							<>
								<div className="overflow-x-auto">
									<table className="min-w-full divide-y divide-secondary-200 dark:divide-secondary-600">
										<thead className="bg-secondary-50 dark:bg-secondary-700">
											<tr>
												<th className="px-4 py-2 text-left text-xs font-medium text-secondary-500 dark:text-secondary-300 uppercase tracking-wider w-28">
													Status
												</th>
												<th className="px-4 py-2 text-left text-xs font-medium text-secondary-500 dark:text-secondary-300 uppercase tracking-wider">
													Rule
												</th>
												<th className="px-4 py-2 text-left text-xs font-medium text-secondary-500 dark:text-secondary-300 uppercase tracking-wider w-24">
													Severity
												</th>
												<th className="px-4 py-2 text-left text-xs font-medium text-secondary-500 dark:text-secondary-300 uppercase tracking-wider w-28">
													Profile
												</th>
											</tr>
										</thead>
										<tbody className="bg-white dark:bg-secondary-800 divide-y divide-secondary-200 dark:divide-secondary-600">
											{results.map((row) => {
												const rule = row.compliance_rules;
												const rule_id = rule?.id;
												const title =
													rule?.title || row.rule?.title || row.title || "—";
												const severity =
													rule?.severity || row.severity || "unknown";
												return (
													<tr
														key={row.id}
														className="hover:bg-secondary-50 dark:hover:bg-secondary-700 transition-colors"
													>
														<td className="px-4 py-2 whitespace-nowrap text-sm">
															<div className="flex items-center gap-2">
																{get_status_icon(row.status)}
																<span className="text-secondary-700 dark:text-secondary-300">
																	{normalize_status_display(row.status)}
																</span>
															</div>
														</td>
														<td className="px-4 py-2 text-sm">
															{rule_id ? (
																<Link
																	to={`/compliance/rules/${rule_id}`}
																	className="font-medium text-primary-600 hover:text-primary-900 dark:text-primary-400 dark:hover:text-primary-300"
																>
																	{title}
																</Link>
															) : (
																<span className="text-secondary-900 dark:text-white">
																	{title}
																</span>
															)}
														</td>
														<td className="px-4 py-2 whitespace-nowrap">
															<span
																className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
																	SEVERITY_COLORS[severity] ||
																	SEVERITY_COLORS.unknown
																}`}
															>
																{(severity || "unknown")
																	.charAt(0)
																	.toUpperCase() +
																	(severity || "unknown").slice(1)}
															</span>
														</td>
														<td className="px-4 py-2 whitespace-nowrap text-sm text-secondary-500 dark:text-secondary-400">
															{profile_type === "docker-bench"
																? "Docker Bench"
																: "OpenSCAP"}
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>

								{total_pages > 1 && (
									<div className="flex items-center justify-between px-4 py-3 border-t border-secondary-200 dark:border-secondary-600">
										<p className="text-sm text-secondary-500 dark:text-secondary-400">
											Showing {page * LIMIT + 1}–
											{Math.min((page + 1) * LIMIT, total)} of {total} rules
										</p>
										<div className="flex items-center gap-2">
											<button
												type="button"
												onClick={() => set_page((p) => Math.max(0, p - 1))}
												disabled={page === 0}
												className="p-1.5 rounded-lg bg-secondary-100 dark:bg-secondary-700 text-secondary-600 dark:text-secondary-300 hover:bg-secondary-200 dark:hover:bg-secondary-600 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center"
											>
												<ChevronLeft className="h-4 w-4" />
											</button>
											<span className="text-sm text-secondary-500 dark:text-secondary-400">
												Page {page + 1} of {total_pages}
											</span>
											<button
												type="button"
												onClick={() =>
													set_page((p) => Math.min(total_pages - 1, p + 1))
												}
												disabled={page >= total_pages - 1}
												className="p-1.5 rounded-lg bg-secondary-100 dark:bg-secondary-700 text-secondary-600 dark:text-secondary-300 hover:bg-secondary-200 dark:hover:bg-secondary-600 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center"
											>
												<ChevronRight className="h-4 w-4" />
											</button>
										</div>
									</div>
								)}
							</>
						)}
					</>
				)}
			</div>

			{ai_open && (
				<div className="fixed inset-0 z-50 flex items-center justify-center p-4">
					<button
						type="button"
						aria-label="Close"
						className="fixed inset-0 bg-black/40 cursor-default"
						onClick={() => !ai_applying && set_ai_open(false)}
					/>
					<div className="relative bg-white dark:bg-secondary-800 rounded-lg shadow-xl max-w-2xl w-full max-h-[85vh] overflow-auto p-4">
						<div className="flex items-center justify-between mb-3">
							<h3 className="text-base font-semibold text-secondary-900 dark:text-white inline-flex items-center gap-2">
								<Sparkles className="h-4 w-4 text-primary-600" />
								AI Remediation
							</h3>
							<button
								type="button"
								onClick={() => !ai_applying && set_ai_open(false)}
								className="p-1 rounded hover:bg-secondary-100 dark:hover:bg-secondary-700 text-secondary-500"
							>
								<X className="h-4 w-4" />
							</button>
						</div>

						{ai_loading ? (
							<div className="flex items-center justify-center py-10 gap-2 text-secondary-500">
								<RefreshCw className="h-5 w-5 animate-spin" />
								Analyzing failed rules…
							</div>
						) : ai_error ? (
							<p className="text-sm text-red-600 dark:text-red-400">
								{ai_error}
							</p>
						) : ai_plan ? (
							<>
								<p className="text-xs text-secondary-500 dark:text-secondary-400 mb-2">
									{ai_plan.total_failed} failed rule(s); the AI picks which
									stored OpenSCAP fixes are safe to apply now.
									{ai_plan.triage_source && ai_plan.triage_source !== "ai" && (
										<span className="text-amber-600">
											{" "}
											(triage: {ai_plan.triage_source} — nothing will be
											auto-applied)
										</span>
									)}
								</p>

								{Array.isArray(ai_plan.applied) &&
								ai_plan.applied.length > 0 ? (
									<div className="text-sm text-green-700 dark:text-green-400 mb-2">
										Applied {ai_plan.applied_count} fix(es). Re-run the scan to
										confirm.
									</div>
								) : null}

								<ul className="space-y-1 max-h-[50vh] overflow-auto mb-3">
									{(ai_plan.plan || []).map((p) => {
										const done =
											applied_rules[p.rule_id] ||
											(ai_plan.applied || []).some(
												(a) => a.rule_id === p.rule_id,
											);
										const busy = rule_applying === p.rule_id;
										return (
											<li
												key={p.rule_id}
												className="flex items-start justify-between gap-2 text-sm border-b border-secondary-100 dark:border-secondary-700 py-1"
											>
												<div className="min-w-0">
													<span
														className={`inline-block px-1.5 py-0.5 rounded text-xs font-medium mr-2 ${
															p.decision === "remediate"
																? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300"
																: "bg-secondary-100 text-secondary-600 dark:bg-secondary-700 dark:text-secondary-400"
														}`}
													>
														{p.decision}
													</span>
													<span className="font-medium text-secondary-800 dark:text-secondary-200">
														{p.title}
													</span>
													{p.reason && (
														<span className="block text-xs text-secondary-500 dark:text-secondary-400 ml-1">
															{p.reason}
														</span>
													)}
												</div>
												<div className="flex-shrink-0">
													{done ? (
														<span className="text-xs text-green-600 dark:text-green-400 whitespace-nowrap">
															Applied ✓
														</span>
													) : (
														<button
															type="button"
															onClick={() => apply_single_rule(p.rule_id)}
															disabled={!!rule_applying}
															className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border border-secondary-300 dark:border-secondary-600 text-secondary-700 dark:text-secondary-300 hover:bg-secondary-100 dark:hover:bg-secondary-700 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
															title="Apply this rule's OpenSCAP fix (supervised)"
														>
															{busy && (
																<RefreshCw className="h-3 w-3 animate-spin" />
															)}
															Apply (OpenSCAP)
														</button>
													)}
												</div>
											</li>
										);
									})}
								</ul>

								{(!ai_plan.applied || ai_plan.applied.length === 0) && (
									<div className="flex justify-end gap-2">
										<button
											type="button"
											onClick={() => set_ai_open(false)}
											className="px-3 py-1.5 rounded-lg text-sm text-secondary-600 dark:text-secondary-300 hover:bg-secondary-100 dark:hover:bg-secondary-700"
										>
											Cancel
										</button>
										<button
											type="button"
											onClick={apply_ai_remediation}
											disabled={
												ai_applying ||
												!ai_plan.would_apply ||
												ai_plan.would_apply.length === 0
											}
											className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40 disabled:cursor-not-allowed"
										>
											{ai_applying && (
												<RefreshCw className="h-4 w-4 animate-spin" />
											)}
											Apply {ai_plan.would_apply?.length || 0} fix(es)
										</button>
									</div>
								)}
							</>
						) : null}
					</div>
				</div>
			)}
		</div>
	);
};

export default HostComplianceDetail;
