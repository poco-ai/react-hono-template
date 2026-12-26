import type { GrowthPeriod } from "@api/features/analytics/services/growth.service";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@workspace/ui/components/badge";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import { Progress } from "@workspace/ui/components/progress";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@workspace/ui/components/table";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MutationError } from "@/components/mutation-error";
import { formatDateTime } from "@/lib/format";
import { useDocumentTitle } from "@/lib/use-document-title";
import {
	type GrowthReport,
	type GrowthSource,
	growthQuery,
	rate,
	totals,
	useGrowthProbe,
} from "./data";

function GrowthChart({ report }: { report: GrowthReport }) {
	const { t } = useTranslation();
	const [channel, select] = useState<GrowthSource | "all">("all");
	const all = totals(report.sources);
	const selected = report.sources.find((row) => row.source === channel) ?? all;
	const { signups, joined, activated, eligible, retained } = selected;
	const rows = [{ source: "all" as const, ...all }, ...report.sources];
	return (
		<>
			<div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
				<Card>
					<CardContent
						className="space-y-4"
						title={t("growth.range", { from: report.from, to: report.to })}
					>
						{(
							[
								["signups", signups],
								["joined", joined],
								["activated", activated],
							] as const
						).map(([name, value]) => (
							<div key={name} className="space-y-2">
								<div className="flex justify-between gap-2 text-sm">
									<span>{t(`growth.${name}`)}</span>
									<div className="tabular-nums">
										{value}{" "}
										<span className="ml-2 text-muted-foreground">
											{rate(value, signups)}
										</span>
									</div>
								</div>
								<Progress
									aria-label={t(`growth.${name}`)}
									value={signups ? (100 * value) / signups : 0}
									className="[&_[data-slot=progress-track]]:h-2"
								/>
							</div>
						))}
					</CardContent>
				</Card>
				<Card>
					<CardContent
						className="flex flex-1 flex-col justify-between gap-4 tabular-nums"
						title={t("growth.range", {
							from: report.retentionFrom,
							to: report.retentionTo,
						})}
					>
						<div className="flex items-center justify-between gap-2">
							<span>{t("growth.retention")}</span>
							<span className="text-muted-foreground">
								{`${retained} / ${eligible}`}
							</span>
						</div>
						<strong className="text-4xl font-semibold tracking-tight">
							{rate(retained, eligible)}
						</strong>
						<Progress
							aria-label={t("growth.retention")}
							value={eligible ? (100 * retained) / eligible : 0}
							className="[&_[data-slot=progress-track]]:h-2"
						/>
					</CardContent>
				</Card>
			</div>
			<Card>
				<CardHeader>
					<CardTitle>{t("growth.sources")}</CardTitle>
				</CardHeader>
				<CardContent>
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>{t("growth.source")}</TableHead>
								<TableHead className="text-right">
									{t("growth.signups")}
								</TableHead>
								<TableHead className="text-right">
									{t("growth.activation")}
								</TableHead>
								<TableHead className="text-right">
									{t("growth.retention")}
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((row) => (
								<TableRow
									key={row.source}
									data-state={row.source === channel ? "selected" : undefined}
									className="tabular-nums"
								>
									<TableCell>
										<Button
											variant="ghost"
											size="sm"
											aria-pressed={row.source === channel}
											onClick={() => select(row.source)}
										>
											{t(`growth.channels.${row.source}`)}
										</Button>
									</TableCell>
									<TableCell className="text-right">{row.signups}</TableCell>
									<TableCell className="text-right">
										{rate(row.activated, row.signups)}
									</TableCell>
									<TableCell className="text-right">
										{rate(row.retained, row.eligible)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</CardContent>
			</Card>
		</>
	);
}

export function GrowthPage() {
	const { t } = useTranslation();
	useDocumentTitle(t("growth.title"));
	const [days, setDays] = useState<GrowthPeriod>(7);
	const { data, error, isPending } = useQuery(growthQuery(days));
	const probe = useGrowthProbe();
	const status = probe.data?.status;
	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-3">
					<h1 className="text-2xl font-semibold tracking-tight">
						{t("growth.title")}
					</h1>
					{data && (
						<Badge
							variant="secondary"
							title={
								data.updatedAt
									? t("growth.updated", {
											date: formatDateTime(data.updatedAt),
										})
									: undefined
							}
						>
							{t(data.capture ? "growth.captureOn" : "growth.captureOff")}
						</Badge>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{data?.updatedAt && (
						<div className="flex gap-1 rounded-lg border p-0.5">
							{([7, 28] as const).map((day) => (
								<Button
									key={day}
									size="sm"
									variant={days === day ? "secondary" : "ghost"}
									aria-pressed={day === days}
									onClick={() => setDays(day)}
								>
									{t("growth.days", { count: day })}
								</Button>
							))}
						</div>
					)}
					{data?.dashboardUrl && (
						<a
							href={data.dashboardUrl}
							target="_blank"
							rel="noopener noreferrer"
							className={buttonVariants({ variant: "outline" })}
						>
							{t("growth.dashboard")}
							<ArrowUpRight />
						</a>
					)}
					{data && data.status !== "unconfigured" && (
						<Button
							variant="outline"
							disabled={probe.isPending}
							onClick={() => probe.mutate()}
						>
							<RefreshCw
								className={probe.isPending ? "animate-spin" : undefined}
							/>
							{t("growth.check")}
						</Button>
					)}
				</div>
			</div>
			{isPending && <Skeleton className="h-48" />}
			{error && <MutationError error={error} />}
			{probe.error && <MutationError error={probe.error} />}
			{status && (
				<p role="status" className="text-sm text-muted-foreground">
					{t("growth.probe", {
						result: t(`growth.status.${status}`),
						ms: probe.data?.latencyMs,
					})}
				</p>
			)}
			{data && (
				<>
					{data.status === "stale" && (
						<p role="status" className="text-sm text-muted-foreground">
							{t("growth.status.stale")}
						</p>
					)}
					{data.sources.length ? (
						<GrowthChart key={days} report={data} />
					) : (
						<Card>
							<CardContent className="py-8 text-center text-muted-foreground">
								{data.updatedAt
									? t("growth.noData")
									: t(`growth.status.${data.status}`)}
							</CardContent>
						</Card>
					)}
				</>
			)}
		</div>
	);
}
