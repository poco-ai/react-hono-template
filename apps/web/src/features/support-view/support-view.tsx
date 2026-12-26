import { useQuery } from "@tanstack/react-query";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@workspace/ui/components/dialog";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@workspace/ui/components/select";
import { Eye, LogOut, ShieldCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MutationError } from "@/components/mutation-error";
import { useSession } from "@/features/auth/data";
import { useDocumentTitle } from "@/lib/use-document-title";
import {
	type Reason,
	reasons,
	type SupportSummary,
	supportQuery,
	useEndView,
	useStartView,
	useSupportSync,
} from "./data";

function useSupportSession() {
	const { data } = useSession();
	return data?.user.role === "admin" ? data.session.id : "";
}

export function ViewAs({ userId, orgId }: { userId: string; orgId: string }) {
	const { t } = useTranslation();
	const sessionId = useSupportSession();
	const { data, refetch, isFetching } = useQuery(supportQuery(sessionId));
	const start = useStartView(sessionId);
	const [open, setOpen] = useState(false);
	const [reason, setReason] = useState<Reason | null>(null);
	if (!data?.enabled || data.view) return null;
	return (
		<>
			<Button
				variant="outline"
				onClick={() => {
					setReason(null);
					start.reset();
					setOpen(true);
					void refetch();
				}}
			>
				<Eye />
				{t("supportView.start")}
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent closeLabel={t("common.close")}>
					<DialogHeader>
						<DialogTitle>{t("supportView.confirmTitle")}</DialogTitle>
					</DialogHeader>
					<dl className="rounded-lg border bg-muted/40 px-3 py-2">
						<Fact label={t("supportView.target")} value={userId} />
						<Fact label={t("adminOrgs.org")} value={orgId} />
					</dl>
					{data.fresh ? (
						<Select
							value={reason}
							onValueChange={(value) =>
								setReason(reasons.find((r) => r === value) ?? null)
							}
						>
							<SelectTrigger
								className="w-full"
								aria-label={t("supportView.reason")}
							>
								<SelectValue placeholder={t("supportView.reason")}>
									{reason ? t(`supportView.reasons.${reason}`) : null}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{reasons.map((r) => (
									<SelectItem key={r} value={r}>
										{t(`supportView.reasons.${r}`)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					) : (
						<p className="text-muted-foreground">{t("supportView.expired")}</p>
					)}
					<MutationError error={start.error} />
					<DialogFooter>
						<Button
							variant="outline"
							disabled={start.isPending}
							onClick={() => setOpen(false)}
						>
							{t("common.cancel")}
						</Button>
						<Button
							disabled={!data.fresh || !reason || start.isPending || isFetching}
							onClick={() => {
								if (reason) start.mutate({ userId, orgId, reason });
							}}
						>
							{t("supportView.confirm")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

function Fact({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex justify-between gap-4 py-2">
			<dt className="shrink-0 text-muted-foreground">{label}</dt>
			<dd className="min-w-0 text-right font-medium wrap-anywhere">{value}</dd>
		</div>
	);
}

export function remaining(expiresAt: string, now: number) {
	const seconds = Math.ceil((Date.parse(expiresAt) - now) / 1000);
	if (!Number.isFinite(seconds) || seconds <= 0) return null;
	return [Math.floor(seconds / 60), seconds % 60]
		.map((n) => String(n).padStart(2, "0"))
		.join(":");
}

export function Summary({
	view,
	clock,
	exit,
}: {
	view: SupportSummary;
	clock: string;
	exit: ReactNode;
}) {
	const { t } = useTranslation();
	useDocumentTitle(t("supportView.title"));
	const reason = reasons.find((value) => value === view.reason);
	const role = view.role;
	return (
		<div className="min-h-svh bg-muted/20">
			<header className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-3 border-b bg-background px-4 py-3 sm:px-8">
				<div className="flex min-w-0 items-center gap-2 text-sm font-medium">
					<ShieldCheck className="size-4 shrink-0" />
					<Badge variant="secondary">{t("supportView.title")}</Badge>
					<span className="truncate">
						{t("supportView.active", { name: view.orgName })}
					</span>
				</div>
				<div className="flex items-center gap-4">
					<span className="text-sm tabular-nums">
						{t("supportView.remaining", { time: clock })}
					</span>
					{exit}
				</div>
			</header>
			<main className="mx-auto max-w-xl px-4 py-12">
				<Card>
					<CardHeader className="border-b">
						<CardTitle className="break-words text-xl">
							{view.orgName}
						</CardTitle>
					</CardHeader>
					<CardContent>
						<dl className="divide-y">
							<Fact
								label={t("supportView.reason")}
								value={
									reason
										? t(`supportView.reasons.${reason}`)
										: t("common.unknown")
								}
							/>
							<Fact label={t("supportView.target")} value={view.userId} />
							<Fact
								label={t("common.email")}
								value={
									view.emailVerified
										? t("supportView.verified")
										: t("supportView.unverified")
								}
							/>
							<Fact
								label={t("common.role")}
								value={
									role === "admin" || role === "owner" || role === "member"
										? t(`members.roles.${role}`)
										: role
								}
							/>
							<Fact
								label={t("adminOrgs.status")}
								value={
									view.frozen ? t("adminOrgs.frozen") : t("adminOrgs.active")
								}
							/>
							<Fact
								label={t("adminOrgs.plan")}
								value={
									view.plan === "pro"
										? t("adminOrgs.planPro")
										: t("adminOrgs.planFree")
								}
							/>
							<Fact
								label={t("adminOrgs.members")}
								value={`${view.memberCount} / ${view.memberLimit < 0 ? "∞" : view.memberLimit}`}
							/>
						</dl>
					</CardContent>
				</Card>
			</main>
		</div>
	);
}

export function SupportBanner({ children }: { children: ReactNode }) {
	const { t } = useTranslation();
	const sessionId = useSupportSession();
	const { data, isPending, isError, refetch } = useQuery(
		supportQuery(sessionId),
	);
	const end = useEndView(sessionId);
	useSupportSync(sessionId);
	const view = data?.view;
	const [now, setNow] = useState(Date.now);
	const clock = view
		? remaining(view.expiresAt, Math.max(now, Date.now()))
		: null;
	useEffect(() => {
		if (!view) return;
		const tick = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(tick);
	}, [view]);
	useEffect(() => {
		if (view && !clock) void refetch();
	}, [view, clock, refetch]);

	if (!sessionId) return children;
	if (isPending)
		return (
			<p className="p-8 text-center text-sm text-muted-foreground">
				{t("supportView.rechecking")}
			</p>
		);
	const exit = (
		<div className="flex flex-wrap items-center gap-2">
			<MutationError error={end.error} />
			<Button
				variant="outline"
				disabled={end.isPending}
				onClick={() => end.mutate()}
			>
				<LogOut />
				{t("supportView.exit")}
			</Button>
		</div>
	);
	if (isError)
		return (
			<div className="mx-auto max-w-md space-y-4 p-6 text-sm">
				<p>{t("supportView.loadError")}</p>
				<div className="flex items-center gap-2">
					<Button onClick={() => void refetch()}>{t("common.retry")}</Button>
					{exit}
				</div>
			</div>
		);
	if (!view) return children;
	if (!clock)
		return (
			<div className="flex items-center justify-center gap-4 p-8 text-sm">
				{t("supportView.rechecking")}
				{exit}
			</div>
		);
	return <Summary view={view} clock={clock} exit={exit} />;
}
