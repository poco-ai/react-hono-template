import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Card, CardContent } from "@workspace/ui/components/card";
import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { growthQuery, rate, totals } from "./data";

export function GrowthSignal({ days }: { days: 7 | 28 }) {
	const { t } = useTranslation();
	const { data } = useQuery(growthQuery(days));
	if (data?.status !== "ready" || !data.sources.length) return null;
	const summary = totals(data.sources);
	return (
		<Link
			to="/admin/growth"
			className="block rounded-xl focus-visible:ring-2 focus-visible:ring-ring"
		>
			<Card size="sm" className="transition-colors hover:bg-accent/40">
				<CardContent className="space-y-3">
					<div className="flex items-center justify-between text-sm font-medium">
						{t("growth.title")}
						<ArrowUpRight className="size-4 text-muted-foreground" />
					</div>
					<div className="grid grid-cols-2 gap-2 tabular-nums">
						<div>
							<p className="text-xs text-muted-foreground">
								{t("growth.activation")}
							</p>
							<b className="text-lg font-semibold">
								{rate(summary.activated, summary.signups)}
							</b>
						</div>
						<div>
							<p className="text-xs text-muted-foreground">
								{t("growth.retention")}
							</p>
							<b className="text-lg font-semibold">
								{rate(summary.retained, summary.eligible)}
							</b>
						</div>
					</div>
				</CardContent>
			</Card>
		</Link>
	);
}
