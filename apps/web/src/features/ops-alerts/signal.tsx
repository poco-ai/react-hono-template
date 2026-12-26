import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge } from "@workspace/ui/components/badge";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import { ArrowUpRight, CircleCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatRelativeTime } from "@/lib/format";
import { type AlertItem, alertsQuery, pendingCount } from "./data";

export function Severity({ item }: { item: AlertItem }) {
	if (item.severity === "info") return null;
	return (
		<Badge
			variant={
				item.severity === "P1" && item.state !== "resolved"
					? "destructive"
					: "secondary"
			}
		>
			{item.severity}
		</Badge>
	);
}

export function AlertSignal() {
	const { t } = useTranslation();
	const { data, isPending, isError } = useQuery(alertsQuery());
	return (
		<Card size="sm" className="min-w-0">
			<CardHeader>
				<CardTitle className="flex items-center justify-between gap-2 text-sm font-medium">
					<span>
						{t("opsAlerts.pending")}{" "}
						{data && (
							<Badge variant="secondary" className="ml-1">
								{pendingCount(data)}
							</Badge>
						)}
					</span>
					<Link
						className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
						to="/admin/alerts"
					>
						{t("opsAlerts.view")}
						<ArrowUpRight className="size-3.5" />
					</Link>
				</CardTitle>
			</CardHeader>
			<CardContent className="flex flex-1 flex-col">
				{isPending || isError ? (
					<span className="text-sm text-muted-foreground">
						{t(isError ? "common.failedToLoad" : "common.loading")}
					</span>
				) : data?.items.length ? (
					<div className="divide-y">
						{data.items.slice(0, 3).map((item) => (
							<Link
								key={item.id}
								to="/admin/alerts"
								className="flex items-center gap-3 py-3 hover:text-muted-foreground"
							>
								<Severity item={item} />
								<div className="min-w-0 flex-1">
									<p className="truncate text-sm font-medium">
										{t(`opsAlerts.title.${item.rule}`)}
									</p>
									<p className="mt-1 text-xs text-muted-foreground">
										{t(`opsAlerts.state.${item.state}`)} ·{" "}
										{formatRelativeTime(item.lastSeenAt)}
									</p>
								</div>
							</Link>
						))}
					</div>
				) : (
					<div className="my-auto flex flex-col items-center gap-2 py-6 text-sm text-muted-foreground">
						<CircleCheck className="size-5" />
						{t("opsAlerts.clear")}
					</div>
				)}
			</CardContent>
		</Card>
	);
}
