import { useQuery } from "@tanstack/react-query";
import { Server } from "lucide-react";
import { Link } from "react-router-dom";
import api from "../../utils/api";

const STATE_STYLES = {
	running: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
	stopped:
		"bg-secondary-100 text-secondary-700 dark:bg-secondary-700 dark:text-secondary-300",
	paused:
		"bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
	unknown:
		"bg-secondary-100 text-secondary-500 dark:bg-secondary-800 dark:text-secondary-400",
};

export default function VmTab({ hostIp }) {
	const { data, isLoading } = useQuery({
		queryKey: ["vms", "host", hostIp],
		queryFn: async () => {
			const res = await api.get("/vms", {
				params: { host: hostIp, limit: 500 },
			});
			return res.data;
		},
		enabled: !!hostIp,
	});

	const rows = data?.data || [];

	if (!hostIp) {
		return (
			<div className="text-sm text-secondary-500">
				No IP recorded for this host.
			</div>
		);
	}

	if (isLoading) {
		return <div className="text-sm text-secondary-500">Loading VMs…</div>;
	}

	if (rows.length === 0) {
		return (
			<div className="flex flex-col items-center justify-center py-12 text-center">
				<Server className="h-10 w-10 text-secondary-300 mb-3" />
				<p className="text-sm text-secondary-600 dark:text-secondary-400">
					No virtual machines hosted on {hostIp}.
				</p>
				<p className="text-xs text-secondary-500 mt-1">
					VMs are collected from Hyper-V hosts and VirtFusion.{" "}
					<Link to="/vms" className="text-primary-600 hover:underline">
						View all VMs
					</Link>
				</p>
			</div>
		);
	}

	return (
		<div>
			<p className="text-sm text-secondary-600 dark:text-secondary-400 mb-3">
				{rows.length} virtual machine{rows.length === 1 ? "" : "s"} hosted on
				this machine.
			</p>
			<div className="overflow-auto border border-secondary-200 dark:border-secondary-700 rounded">
				<table className="min-w-full divide-y divide-secondary-200 dark:divide-secondary-700 text-sm">
					<thead className="bg-secondary-50 dark:bg-secondary-800 text-left">
						<tr>
							<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
								Name
							</th>
							<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
								Source
							</th>
							<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
								State
							</th>
							<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
								vCPU
							</th>
							<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
								RAM
							</th>
							<th className="px-4 py-3 font-medium text-secondary-600 dark:text-secondary-300">
								IP
							</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-secondary-100 dark:divide-secondary-700">
						{rows.map((r) => (
							<tr key={r.id}>
								<td className="px-4 py-2 font-medium text-secondary-900 dark:text-white">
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
								<td className="px-4 py-2 text-secondary-600 dark:text-secondary-400">
									{r.source}
								</td>
								<td className="px-4 py-2">
									<span
										className={`px-2 py-0.5 rounded text-xs font-medium ${
											STATE_STYLES[r.state] || STATE_STYLES.unknown
										}`}
									>
										{r.state || "unknown"}
									</span>
								</td>
								<td className="px-4 py-2">{r.vcpu ?? "—"}</td>
								<td className="px-4 py-2">
									{r.ram_mb ? `${r.ram_mb} MB` : "—"}
								</td>
								<td className="px-4 py-2 font-mono text-xs">{r.ip || "—"}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
