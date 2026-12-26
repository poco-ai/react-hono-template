import type { Channel } from "@api/features/ops-alerts/model";
import { useQuery } from "@tanstack/react-query";
import type { AuditAction } from "@workspace/shared";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent } from "@workspace/ui/components/card";
import { Switch } from "@workspace/ui/components/switch";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@workspace/ui/components/tabs";
import { BellOff, RefreshCw, Send } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { MutationError } from "@/components/mutation-error";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { useDocumentTitle } from "@/lib/use-document-title";
import {
	type AlertItem,
	type AlertOverview,
	alertsQuery,
	type Filter,
	pendingCount,
	useChangeAlert,
	useChangeRule,
	useRetryDelivery,
	useTestChannel,
} from "./data";
import { Severity } from "./signal";

function EventRow({ item }: { item: AlertItem }) {
	const { t } = useTranslation();
	const [confirm, setConfirm] = useState(false);
	const mutation = useChangeAlert();
	const muted = item.mutedUntil && Date.parse(item.mutedUntil) > Date.now();
	const action = !item.assigned
		? "claim"
		: item.state === "claimed"
			? "verify"
			: "resolve";
	const canAct = item.state !== "resolved" && (item.mine || !item.assigned);
	const subject = item.subject;
	const detail = item.digest
		? t("opsAlerts.daily", item.digest)
		: item.rule === "delivery" && subject
			? t("opsAlerts.queue", { n: subject })
			: item.rule === "security" && subject
				? t(`audit.actions.${subject as AuditAction}`, {
						defaultValue: subject,
					})
				: item.rule === "posthog" && subject
					? subject.replace(/^(firing|error|updated) · /, "")
					: subject;
	return (
		<div className="flex flex-wrap items-center justify-between gap-3 py-4">
			<div className="flex min-w-0 flex-col gap-1.5">
				<div className="flex flex-wrap items-center gap-2">
					<Severity item={item} />
					<span className="text-sm font-medium">
						{t(
							item.rule === "posthog" && subject?.startsWith("error")
								? "opsAlerts.posthogError"
								: `opsAlerts.title.${item.rule}`,
						)}
					</span>
					{detail && <span className="wrap-anywhere text-sm">{detail}</span>}
					{!item.digest && (
						<Badge variant="outline">
							{t(`opsAlerts.state.${item.state}`)}
						</Badge>
					)}
					{item.mine && (
						<span className="text-xs text-muted-foreground">
							{t("opsAlerts.owned")}
						</span>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
					<span className="font-mono">#{item.id.slice(0, 8)}</span>
					<time
						dateTime={item.lastSeenAt}
						title={formatDateTime(item.lastSeenAt)}
					>
						{formatRelativeTime(item.lastSeenAt)}
					</time>
					{item.occurrences > 1 && (
						<span>{t("opsAlerts.triggered", { times: item.occurrences })}</span>
					)}
					{muted && (
						<span>
							{t("opsAlerts.muted", { time: formatDateTime(item.mutedUntil) })}
						</span>
					)}
				</div>
				{!confirm && <MutationError error={mutation.error} />}
			</div>
			{canAct && (
				<div className="flex flex-wrap gap-1.5">
					<Button
						variant="ghost"
						size="sm"
						disabled={mutation.isPending}
						onClick={() => mutation.mutate({ id: item.id, action: "silence" })}
					>
						<BellOff />
						{t(muted ? "opsAlerts.unmute" : "opsAlerts.action.silence")}
					</Button>
					<Button
						size="sm"
						variant={item.mine ? "default" : "outline"}
						disabled={mutation.isPending}
						onClick={() => {
							if (action === "resolve") {
								mutation.reset();
								setConfirm(true);
							} else mutation.mutate({ id: item.id, action });
						}}
					>
						{t(`opsAlerts.action.${action}`)}
					</Button>
					<ConfirmDialog
						variant="default"
						open={confirm}
						onOpenChange={setConfirm}
						title={t("opsAlerts.resolveConfirm")}
						confirmLabel={t("opsAlerts.action.resolve")}
						pending={mutation.isPending}
						error={mutation.error}
						onConfirm={() =>
							mutation.mutate(
								{ id: item.id, action: "resolve" },
								{ onSuccess: () => setConfirm(false) },
							)
						}
					/>
				</div>
			)}
		</div>
	);
}

function Rules({ data }: { data: AlertOverview }) {
	const { t } = useTranslation();
	const change = useChangeRule();
	return (
		<div className="space-y-3">
			<MutationError error={change.error} />
			<Card>
				<CardContent className="divide-y">
					{data.rules.map(({ rule, enabled, targets }) => {
						const needsRelay = rule === "posthog" && !data.posthog;
						const choices =
							enabled && !needsRelay
								? data.targets.filter(
										(x) => x.ready || targets.includes(x.channel),
									)
								: [];
						const internal =
							enabled &&
							!needsRelay &&
							data.enabled &&
							!choices.some((x) => x.ready && targets.includes(x.channel));
						return (
							<div
								key={rule}
								className="flex items-center gap-3 py-4 first:pt-0 last:pb-0"
							>
								<div className="flex min-w-0 flex-wrap items-center gap-2">
									<span className="font-medium">
										{t(`opsAlerts.title.${rule}`)}
									</span>
									{enabled && needsRelay && (
										<Badge variant="outline">{t("opsAlerts.needsRelay")}</Badge>
									)}
									{internal && (
										<Badge variant="secondary">{t("opsAlerts.internal")}</Badge>
									)}
									{choices.map(({ channel, ready }) => {
										const selected = targets.includes(channel);
										return (
											<Button
												size="xs"
												key={channel}
												aria-pressed={selected}
												variant={selected ? "default" : "outline"}
												disabled={change.isPending}
												onClick={() =>
													change.mutate({
														rule,
														enabled,
														targets: selected
															? targets.filter((x) => x !== channel)
															: [...targets, channel],
													})
												}
											>
												{t(`opsAlerts.channel.${channel}`)}
												{!ready && ` · ${t("opsAlerts.unavailable")}`}
											</Button>
										);
									})}
								</div>
								<Switch
									className="ml-auto"
									checked={enabled}
									aria-label={t(`opsAlerts.title.${rule}`)}
									disabled={change.isPending}
									onCheckedChange={(value) =>
										change.mutate({ rule, enabled: value, targets })
									}
								/>
							</div>
						);
					})}
				</CardContent>
			</Card>
		</div>
	);
}

function Channels({ data }: { data: AlertOverview }) {
	const { t } = useTranslation();
	const [selected, setSelected] = useState<Channel | null>(null);
	const test = useTestChannel();
	return (
		<>
			<Card>
				<CardContent className="divide-y">
					{data.targets.map(({ channel, ready }) => (
						<div
							key={channel}
							className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
						>
							<div className="flex flex-wrap items-center gap-2">
								<span className="font-medium">
									{t(`opsAlerts.channel.${channel}`)}
								</span>
								<Badge variant={ready ? "secondary" : "outline"}>
									{t(
										ready
											? "opsAlerts.ready"
											: data.enabled
												? "opsAlerts.unavailable"
												: "common.disabled",
									)}
								</Badge>
								{test.variables === channel && test.data && (
									<span role="status" className="text-xs text-muted-foreground">
										{t("opsAlerts.result", {
											status: t(`opsAlerts.status.${test.data.status}`),
											ms: test.data.latencyMs,
										})}
									</span>
								)}
							</div>
							<Button
								size="sm"
								variant="outline"
								disabled={!ready || test.isPending}
								onClick={() => {
									test.reset();
									setSelected(channel);
								}}
							>
								<Send />
								{t("opsAlerts.sendTest")}
							</Button>
						</div>
					))}
				</CardContent>
			</Card>
			{selected && (
				<ConfirmDialog
					variant="default"
					open
					onOpenChange={(open) => {
						if (!open) setSelected(null);
					}}
					title={t("opsAlerts.testConfirm", {
						env: data.environment,
						channel: t(`opsAlerts.channel.${selected}`),
					})}
					confirmLabel={t("opsAlerts.sendTest")}
					pending={test.isPending}
					error={test.error}
					onConfirm={() =>
						test.mutate(selected, { onSuccess: () => setSelected(null) })
					}
				/>
			)}
		</>
	);
}

function Deliveries({ data }: { data: AlertOverview }) {
	const { t } = useTranslation();
	const [target, setTarget] = useState<
		AlertOverview["deliveries"][number] | null
	>(null);
	const retry = useRetryDelivery();
	return (
		<>
			<Card>
				<CardContent className="divide-y">
					{!data.deliveries.length && (
						<EmptyState title={t("opsAlerts.noDeliveries")} />
					)}
					{data.deliveries.map((row) => (
						<div
							key={row.id}
							className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
						>
							<div className="space-y-1.5">
								<p className="flex flex-wrap items-center gap-2 font-medium">
									{t(`opsAlerts.channel.${row.channel}`)} ·{" "}
									{t(`opsAlerts.kind.${row.kind}`)}
									<Badge
										variant={
											row.status === "failed" || row.status === "unknown"
												? "destructive"
												: "secondary"
										}
									>
										{t(`opsAlerts.status.${row.status}`)}
									</Badge>
								</p>
								<p className="flex flex-wrap gap-2 text-xs text-muted-foreground">
									{row.alertId && (
										<span className="font-mono">
											#{row.alertId.slice(0, 8)}
										</span>
									)}
									<span>{formatDateTime(row.updatedAt)}</span>
									<span>{t("opsAlerts.attempts", { n: row.attempts })}</span>
									{row.responseStatus && (
										<span>{`HTTP ${row.responseStatus}`}</span>
									)}
								</p>
							</div>
							{row.alertId &&
								(row.status === "failed" || row.status === "unknown") && (
									<Button
										variant="outline"
										size="sm"
										disabled={
											retry.isPending ||
											!data.targets.some(
												(x) => x.channel === row.channel && x.ready,
											)
										}
										onClick={() => {
											retry.reset();
											setTarget(row);
										}}
									>
										{t("common.retry")}
									</Button>
								)}
						</div>
					))}
				</CardContent>
			</Card>
			{target && (
				<ConfirmDialog
					variant="default"
					open
					onOpenChange={(open) => {
						if (!open) setTarget(null);
					}}
					title={t("opsAlerts.retryConfirm", {
						channel: t(`opsAlerts.channel.${target.channel}`),
					})}
					confirmLabel={t("common.retry")}
					pending={retry.isPending}
					error={retry.error}
					onConfirm={() =>
						retry.mutate(target.id, { onSuccess: () => setTarget(null) })
					}
				/>
			)}
		</>
	);
}

export function AdminAlertsPage() {
	const { t } = useTranslation();
	useDocumentTitle(t("nav.alerts"));
	const [filter, setFilter] = useState<Filter>("active");
	const [page, setPage] = useState(1);
	const query = useQuery(alertsQuery(filter, page));
	const { data } = query;
	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h1 className="text-2xl font-semibold tracking-tight">
					{t("nav.alerts")}
				</h1>
				<div className="flex items-center gap-2">
					{data && !data.enabled && (
						<Badge variant="secondary">{t("opsAlerts.internal")}</Badge>
					)}
					<Button
						variant="outline"
						size="icon-sm"
						aria-label={t("opsAlerts.refresh")}
						disabled={query.isFetching}
						onClick={() => query.refetch()}
					>
						<RefreshCw className={query.isFetching ? "animate-spin" : ""} />
					</Button>
				</div>
			</div>
			<MutationError error={query.error} />
			<Tabs defaultValue="inbox" className="min-w-0 gap-4">
				<div className="overflow-x-auto">
					<TabsList>
						{(["inbox", "rules", "channels", "deliveries"] as const).map(
							(name) => (
								<TabsTrigger
									key={name}
									value={name}
									className="text-xs sm:text-sm"
								>
									{t(`opsAlerts.${name}`)}
								</TabsTrigger>
							),
						)}
					</TabsList>
				</div>
				<TabsContent value="inbox" className="space-y-3">
					<div className="flex flex-wrap gap-1">
						{(["active", "mine", "resolved", "all"] as const).map((option) => (
							<Button
								key={option}
								variant={filter === option ? "secondary" : "ghost"}
								aria-pressed={filter === option}
								size="sm"
								onClick={() => {
									setFilter(option);
									setPage(1);
								}}
							>
								{t(`opsAlerts.filter.${option}`)}
								{option === "active" && data && (
									<span className="tabular-nums">{pendingCount(data)}</span>
								)}
							</Button>
						))}
					</div>
					{data && (
						<Card>
							<CardContent className="divide-y">
								{data.items.length ? (
									data.items.map((item) => (
										<EventRow key={item.id} item={item} />
									))
								) : (
									<EmptyState title={t("opsAlerts.empty")} />
								)}
							</CardContent>
						</Card>
					)}
					{(page > 1 || data?.hasMore) && (
						<div className="flex justify-end gap-2">
							<Button
								variant="outline"
								size="sm"
								disabled={page === 1}
								onClick={() => setPage(page - 1)}
							>
								{t("common.prev")}
							</Button>
							<Button
								variant="outline"
								size="sm"
								disabled={!data?.hasMore}
								onClick={() => setPage(page + 1)}
							>
								{t("common.next")}
							</Button>
						</div>
					)}
				</TabsContent>
				{data && (
					<>
						<TabsContent value="rules">
							<Rules data={data} />
						</TabsContent>
						<TabsContent value="channels">
							<Channels data={data} />
						</TabsContent>
						<TabsContent value="deliveries">
							<Deliveries data={data} />
						</TabsContent>
					</>
				)}
			</Tabs>
		</div>
	);
}
