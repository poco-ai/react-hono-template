import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { cn } from "@workspace/ui/lib/utils";
import {
	ArrowUpRight,
	Building2,
	CircleCheck,
	RefreshCw,
	Sparkles,
	Users,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MutationError } from "@/components/mutation-error";
import { getAdminSignals } from "@/features/registry";
import { useDocumentTitle } from "@/lib/use-document-title";
import { RecentAudit } from "./audit";
import { overviewQuery } from "./data";

const stats = [
	{ key: "users", icon: Users, to: "/admin/users" },
	{ key: "orgs", icon: Building2, to: "/admin/orgs" },
	{ key: "issues", icon: CircleCheck, to: null },
	{ key: "proOrgs", icon: Sparkles, to: null },
] as const;

type Point = { date: string; value: number; previous: number };

function Trend({ points }: { points: Point[] }) {
	const { t } = useTranslation();
	const [active, focus] = useState<Point | null>(null);
	const max = Math.max(1, ...points.flatMap((p) => [p.value, p.previous]));
	const total = points.reduce((sum, p) => sum + p.value, 0);
	const previous = points.reduce((sum, p) => sum + p.previous, 0);
	const selected = active && points.includes(active) ? active : null;
	return (
		<CardContent className="space-y-4">
			<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
				<strong className="text-3xl font-semibold tracking-tight">
					{total.toLocaleString()}
				</strong>
				<span className="text-xs text-muted-foreground">
					{t("opsConsole.compared", { previous: previous.toLocaleString() })}
				</span>
				<span
					className="ml-auto text-xs text-muted-foreground"
					aria-live="polite"
				>
					{selected && t("opsConsole.point", selected)}
				</span>
			</div>
			{total + previous === 0 ? (
				<p className="flex h-40 items-center justify-center text-sm text-muted-foreground">
					{t("opsConsole.empty")}
				</p>
			) : (
				<div className="relative flex h-40 gap-px border-b sm:gap-1">
					{[0, 1, 2, 3].map((n) => (
						<div
							key={n}
							className="pointer-events-none absolute inset-x-0 border-t border-dashed"
							style={{ top: `${n * 25}%` }}
						/>
					))}
					{points.map((p, i) => (
						<Button
							variant="ghost"
							onMouseLeave={() => focus(null)}
							key={p.date}
							type="button"
							aria-label={t("opsConsole.point", p)}
							className="relative flex h-full min-w-0 flex-1 border-0 p-0 items-end justify-center gap-px rounded-t hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
							onFocus={() => focus(p)}
							onBlur={() => focus(null)}
							onMouseEnter={() => focus(p)}
							onClick={() => focus(p)}
						>
							<span
								className="w-2/5 max-w-5 rounded-t-sm bg-primary"
								style={{ height: `${(p.value / max) * 100}%` }}
							/>
							<span
								className="w-2/5 max-w-5 rounded-t-sm bg-muted-foreground/30"
								style={{ height: `${(p.previous / max) * 100}%` }}
							/>
							{(points.length === 7 || i % 7 === 3) && (
								<span className="absolute -bottom-5 text-[10px] text-muted-foreground tabular-nums">
									{p.date.slice(5).replace("-", "/")}
								</span>
							)}
						</Button>
					))}
				</div>
			)}
			<div className="flex items-center justify-center gap-4 pt-5 text-xs text-muted-foreground">
				<span className="inline-flex items-center gap-1.5">
					<span className="size-2 rounded-sm bg-primary" />
					{t("opsConsole.current")}
				</span>
				<span className="inline-flex items-center gap-1.5">
					<span className="size-2 rounded-sm bg-muted-foreground/30" />
					{t("opsConsole.previous")}
				</span>
			</div>
		</CardContent>
	);
}

export function Overview() {
	const { t } = useTranslation();
	useDocumentTitle(t("opsConsole.overview"));
	const [days, setDays] = useState<7 | 28>(7);
	const [metric, setMetric] = useState<"users" | "orgs">("users");
	const { data, error, isFetching, refetch, isPending } = useQuery(
		overviewQuery(days),
	);
	const signals = getAdminSignals();
	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-2xl font-semibold tracking-tight">
					{t("opsConsole.overview")}
				</h1>
				<div className="flex items-center gap-2">
					<div className="flex gap-1 rounded-lg border p-0.5">
						{([7, 28] as const).map((d) => (
							<Button
								key={d}
								variant={days === d ? "secondary" : "ghost"}
								size="sm"
								aria-pressed={days === d}
								onClick={() => setDays(d)}
							>
								{t("opsConsole.window", { days: d })}
							</Button>
						))}
					</div>
					<Button
						variant="outline"
						size="icon"
						aria-label={t("opsConsole.refresh")}
						onClick={() => void refetch()}
						disabled={isFetching}
					>
						<RefreshCw className={cn(isFetching && "animate-spin")} />
					</Button>
				</div>
			</div>
			<MutationError error={error} />
			{isPending && <Skeleton className="h-24 w-full" />}
			{data && (
				<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
					{stats.map(({ key, icon: Icon, to }) => {
						const card = (
							<Card
								key={key}
								className={cn(
									"h-full",
									to && "transition-colors hover:bg-accent/40",
								)}
							>
								<CardHeader className="gap-2">
									<div className="flex items-center justify-between gap-1 text-sm text-muted-foreground">
										<span className="flex items-center gap-2">
											<Icon className="size-4" />
											{t(`adminHome.stats.${key}`)}
										</span>
										{to && <ArrowUpRight className="size-3.5" />}
									</div>
									<CardTitle className="text-3xl font-semibold tabular-nums">
										{data.totals[key]?.toLocaleString() ?? "—"}
									</CardTitle>
								</CardHeader>
							</Card>
						);
						return to ? (
							<Link key={key} to={to}>
								{card}
							</Link>
						) : (
							card
						);
					})}
				</div>
			)}
			<div className="grid gap-4 lg:has-[aside:not(:empty)]:grid-cols-[minmax(0,1fr)_20rem]">
				<Card>
					<CardHeader className="flex flex-wrap items-center justify-between gap-2">
						<CardTitle>{t("opsConsole.trend")}</CardTitle>
						<div className="flex gap-1">
							{(["users", "orgs"] as const).map((m) => (
								<Button
									key={m}
									size="sm"
									variant={metric === m ? "secondary" : "ghost"}
									aria-pressed={metric === m}
									onClick={() => setMetric(m)}
								>
									{t(`opsConsole.${m}`)}
								</Button>
							))}
						</div>
					</CardHeader>
					{data ? (
						<Trend points={data[metric]} />
					) : isPending ? (
						<Skeleton className="mx-4 h-56" />
					) : (
						<p className="p-4 text-muted-foreground">
							{t("opsConsole.unavailable")}
						</p>
					)}
				</Card>
				<aside className="flex min-w-0 flex-col gap-4 empty:hidden">
					{signals.map((Signal) => (
						<Signal key={Signal.name} days={days} />
					))}
				</aside>
			</div>
			<RecentAudit />
		</div>
	);
}
