import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	Boxes,
	Cpu,
	HardDrive,
	PauseCircle,
	PlayCircle,
	RefreshCw,
	Search,
	Server,
	StopCircle,
	X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import api from "../utils/api";

const STATE_STYLES = {
	running: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
	stopped:
		"bg-secondary-100 text-secondary-700 dark:bg-secondary-700 dark:text-secondary-300",
	paused:
		"bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
	unknown:
		"bg-secondary-100 text-secondary-500 dark:bg-secondary-800 dark:text-secondary-400",
};

const SOURCE_TABS = [
	{ id: "all", label: "All VMs", icon: Boxes },
	{ id: "virtfusion", label: "VirtFusion", icon: CloudIcon },
	{ id: "hyperv", label: "Hyper-V", icon: Server },
];

function CloudIcon(props) {
	return <Server {...props} />;
}

function StateBadge({ state }) {
	const cls = STATE_STYLES[state] || STATE_STYLES.unknown;
	return (
		<span className={`px-2 py-0.5 rounded text-xs font-medium ${cls}`}>
			{state || "unknown"}
		</span>
	);
}

function StatCard({ icon: Icon, label, value, sub, color }) {
	return (
		<div className="card p-4">
			<div className="flex items-center">
				<div className="flex-shrink-0">
					<Icon className={`h-5 w-5 ${color} mr-2`} />
				</div>
				<div className="w-0 flex-1">
					<p className="text-sm text-secondary-500 dark:text-white">{label}</p>
					<p className="text-xl font-semibold text-secondary-900 dark:text-white">
						{value}
						{sub && (
							<span className="ml-2 text-sm text-secondary-500 dark:text-secondary-400 font-normal">
								{sub}
							</span>
						)}
					</p>
				</div>
			</div>
		</div>
	);
}

export default function VirtualMachines() {
	const queryClient = useQueryClient();
	const [activeTab, setActiveTab] = useState("all");
	const [search, setSearch] = useState("");
	const [stateFilter, setStateFilter] = useState("all");
	const [collecting, setCollecting] = useState(false);

	const { data, isLoading, error, refetch } = useQuery({
		queryKey: ["vms", "list"],
		queryFn: async () => {
			const res = await api.get("/vms", { params: { limit: 1000 } });
			return res.data;
		},
		refetchInterval: 60000,
	});

	const rows = data?.data || [];

	const stats = useMemo(() => {
		const s = {
			total: rows.length,
			running: 0,
			stopped: 0,
			paused: 0,
			virtfusion: 0,
			hyperv: 0,
		};
		for (const r of rows) {
			s[r.state] = (s[r.state] || 0) + 1;
			s[r.source] = (s[r.source] || 0) + 1;
		}
		return s;
	}, [rows]);

	const filtered = useMemo(() => {
		const q = search.trim().toLowerCase();
		return rows.filter((r) => {
			if (activeTab !== "all" && r.source !== activeTab) return false;
			if (stateFilter !== "all" && r.state !== stateFilter) return false;
			if (!q) return true;
			return (
				(r.name || "").toLowerCase().includes(q) ||
				(r.ip || "").toLowerCase().includes(q) ||
				(r.host || "").toLowerCase().includes(q)
			);
		});
	}, [rows, activeTab, stateFilter, search]);

	const collect = async () => {
		setCollecting(true);
		try {
			await api.post("/vms/collect");
			await refetch();
			queryClient.invalidateQueries({ queryKey: ["vms"] });
		} finally {
			setCollecting(false);
		}
	};

	return (
		<div className="md:h-[calc(100vh-7rem)] md:flex md:flex-col md:overflow-hidden">
			<div className="flex items-center justify-between mb-6">
				<div>
					<h1 className="text-2xl font-semibold text-secondary-900 dark:text-white">
						Virtual Machines
					</h1>
					<p className="text-sm text-secondary-600 dark:text-secondary-400 mt-1">
						Inventory of VirtFusion and Hyper-V VMs across your infrastructure
					</p>
				</div>
				<div className="flex items-center gap-3">
					<button
						type="button"
						onClick={collect}
						disabled={collecting}
						className="btn-outline flex items-center justify-center p-2 disabled:opacity-50"
						title="Collect now"
					>
						<RefreshCw
							className={`h-4 w-4 ${collecting ? "animate-spin" : ""}`}
						/>
					</button>
				</div>
			</div>

			{error && (
				<div className="mb-4 px-3 py-2 rounded bg-red-100 text-red-800 text-sm">
					{error?.response?.data?.error || error.message}
				</div>
			)}

			{/* Stats Summary */}
			<div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
				<StatCard
					icon={Boxes}
					label="Total VMs"
					value={isLoading ? "-" : stats.total}
					sub={`${stats.virtfusion} VF · ${stats.hyperv} HV`}
					color="text-primary-600"
				/>
				<StatCard
					icon={PlayCircle}
					label="Running"
					value={isLoading ? "-" : stats.running}
					sub={`/ ${stats.total} total`}
					color="text-green-600"
				/>
				<StatCard
					icon={StopCircle}
					label="Stopped"
					value={isLoading ? "-" : stats.stopped}
					color="text-secondary-500"
				/>
				<StatCard
					icon={PauseCircle}
					label="Paused"
					value={isLoading ? "-" : stats.paused}
					color="text-yellow-600"
				/>
			</div>

			<div className="card flex-1 flex flex-col overflow-hidden min-h-0">
				{/* Tab Navigation */}
				<div className="border-b border-secondary-200 dark:border-secondary-600">
					<nav className="-mb-px flex space-x-8 px-4" aria-label="Tabs">
						{SOURCE_TABS.map((tab) => {
							const Icon = tab.icon;
							return (
								<button
									key={tab.id}
									type="button"
									onClick={() => {
										setActiveTab(tab.id);
										setSearch("");
									}}
									className={`${
										activeTab === tab.id
											? "border-primary-500 text-primary-600 dark:text-primary-400"
											: "border-transparent text-secondary-500 hover:text-secondary-700 hover:border-secondary-300 dark:text-secondary-400 dark:hover:text-secondary-300"
									} whitespace-nowrap py-4 px-1 border-b-2 font-medium text-sm flex items-center`}
								>
									<Icon className="h-4 w-4 mr-2" />
									{tab.label}
								</button>
							);
						})}
					</nav>
				</div>

				{/* Filters and Search */}
				<div className="p-4 border-b border-secondary-200 dark:border-secondary-600">
					<div className="flex flex-col sm:flex-row gap-4">
						<div className="flex flex-1">
							<div className="relative w-full">
								<div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
									<Search className="h-5 w-5 text-secondary-400" />
								</div>
								<input
									type="text"
									className="block w-full pl-10 pr-3 py-2 border border-secondary-300 dark:border-secondary-600 rounded-md leading-5 bg-white dark:bg-secondary-700 text-secondary-900 dark:text-white placeholder-secondary-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 sm:text-sm"
									placeholder="Search name / IP / host..."
									value={search}
									onChange={(e) => setSearch(e.target.value)}
								/>
								{search && (
									<button
										type="button"
										onClick={() => setSearch("")}
										className="absolute inset-y-0 right-0 pr-3 flex items-center"
									>
										<X className="h-5 w-5 text-secondary-400 hover:text-secondary-600" />
									</button>
								)}
							</div>
						</div>
						<select
							value={stateFilter}
							onChange={(e) => setStateFilter(e.target.value)}
							className="block w-full sm:w-48 pl-3 pr-10 py-2 text-base border-secondary-300 dark:border-secondary-600 focus:outline-none focus:ring-primary-500 focus:border-primary-500 sm:text-sm rounded-md bg-white dark:bg-secondary-700 text-secondary-900 dark:text-white"
						>
							<option value="all">All States</option>
							<option value="running">Running</option>
							<option value="stopped">Stopped</option>
							<option value="paused">Paused</option>
						</select>
					</div>
				</div>

				{/* Table */}
				<div className="flex-1 overflow-auto min-h-0">
					<table className="min-w-full divide-y divide-secondary-200 dark:divide-secondary-700 text-sm">
						<thead className="bg-secondary-50 dark:bg-secondary-800 sticky top-0 text-left">
							<tr>
								<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
									Name
								</th>
								<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
									Source
								</th>
								<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
									Host
								</th>
								<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
									State
								</th>
								<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
									<Cpu className="inline h-4 w-4 mr-1" />
									vCPU
								</th>
								<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
									<HardDrive className="inline h-4 w-4 mr-1" />
									RAM
								</th>
								<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
									IP
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-secondary-100 dark:divide-secondary-700">
							{isLoading && (
								<tr>
									<td
										colSpan={7}
										className="px-4 py-8 text-center text-secondary-500"
									>
										Loading…
									</td>
								</tr>
							)}
							{!isLoading && filtered.length === 0 && (
								<tr>
									<td
										colSpan={7}
										className="px-4 py-8 text-center text-secondary-500"
									>
										No VMs. Click refresh to collect.
									</td>
								</tr>
							)}
							{!isLoading &&
								filtered.map((r) => (
									<tr
										key={r.id}
										className="hover:bg-secondary-50 dark:hover:bg-secondary-800/50"
									>
										<td className="px-4 py-3 font-medium text-secondary-900 dark:text-white">
											{r.patchmon_host_id ? (
												<Link
													to={`/hosts/${r.patchmon_host_id}`}
													className="text-primary-600 hover:underline dark:text-primary-400"
												>
													{r.name}
												</Link>
											) : (
												r.name
											)}
										</td>
										<td className="px-4 py-3">
											<span
												className={`px-2 py-0.5 rounded text-xs font-medium ${
													r.source === "hyperv"
														? "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200"
														: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200"
												}`}
											>
												{r.source}
											</span>
										</td>
										<td className="px-4 py-3 text-secondary-600 dark:text-secondary-400">
											{r.host || "—"}
										</td>
										<td className="px-4 py-3">
											<StateBadge state={r.state} />
										</td>
										<td className="px-4 py-3">{r.vcpu ?? "—"}</td>
										<td className="px-4 py-3">
											{r.ram_mb ? `${r.ram_mb} MB` : "—"}
										</td>
										<td className="px-4 py-3 font-mono text-xs">
											{r.ip || "—"}
										</td>
									</tr>
								))}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	);
}
