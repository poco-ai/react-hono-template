import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	AUDIT_ACTIONS,
	AUDIT_RESULTS,
	type AuditAction,
} from "@workspace/shared";
import { Badge } from "@workspace/ui/components/badge";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import { Input } from "@workspace/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@workspace/ui/components/table";
import { ArrowRight, Download } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MutationError } from "@/components/mutation-error";
import { TablePagination } from "@/components/table-pagination";
import { toastApiError } from "@/lib/errors";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { pageCount } from "@/lib/pagination";
import { useDocumentTitle } from "@/lib/use-document-title";
import { type AuditFilters, adminAuditQuery, exportAudit } from "./data";

export function EventTitle({ action }: { action: string }) {
	const { t } = useTranslation();
	if ((AUDIT_ACTIONS as readonly string[]).includes(action))
		return t(`audit.actions.${action as AuditAction}`);
	const activity = [
		"signup",
		"joined",
		"orgCreated",
		"issue.created",
		"issue.updated",
		"issue.deleted",
		"comment.created",
		"attachment.added",
		"attachment.removed",
	] as const;
	const matched = activity.find((a) => a === action);
	return matched ? t(`opsConsole.events.${matched}`) : action;
}

function AuditRows({
	filters = {},
	page = 1,
	onPageChange,
}: {
	filters?: AuditFilters;
	page?: number;
	onPageChange?: (n: number) => void;
}) {
	const { t } = useTranslation();
	const { data, error, isPending } = useQuery(
		adminAuditQuery(filters, page, onPageChange ? 20 : 5),
	);
	if (isPending) return <Skeleton className="h-32" />;
	if (error) return <MutationError error={error} />;
	if (!data.items.length)
		return (
			<p className="py-8 text-center text-sm text-muted-foreground">
				{t("audit.empty")}
			</p>
		);
	return (
		<>
			<Table
				className={
					onPageChange
						? undefined
						: "max-md:[&_tr>:nth-child(3)]:hidden max-md:[&_tr>:nth-child(4)]:hidden"
				}
			>
				<TableHeader>
					<TableRow>
						<TableHead>{t("audit.action")}</TableHead>
						<TableHead>{t("audit.result")}</TableHead>
						<TableHead>{t("audit.actor")}</TableHead>
						<TableHead>{t("adminOrgs.org")}</TableHead>
						{onPageChange && (
							<>
								<TableHead>{t("audit.target")}</TableHead>
								<TableHead>{t("opsConsole.requestId")}</TableHead>
							</>
						)}
						<TableHead className="text-right">{t("audit.time")}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{data.items.map((event) => (
						<TableRow key={event.id}>
							<TableCell className="font-medium">
								<EventTitle action={event.action} />
							</TableCell>
							<TableCell>
								<Badge
									variant={
										event.result === "denied" ? "destructive" : "secondary"
									}
								>
									{event.result === "denied"
										? t("opsConsole.denied")
										: t("opsConsole.success")}
								</Badge>
							</TableCell>
							<TableCell
								className="max-w-32 truncate font-mono text-xs"
								title={event.actorId ?? event.actorType}
							>
								{event.actorId && event.actorType === "user" ? (
									<Link
										to="/admin/users/$id"
										params={{ id: event.actorId }}
										className="hover:underline"
									>
										{event.actorId}
									</Link>
								) : (
									(event.actorId ?? event.actorType)
								)}
							</TableCell>
							<TableCell
								className="max-w-32 truncate font-mono text-xs"
								title={event.orgId ?? undefined}
							>
								{event.orgId ? (
									<Link
										to="/admin/orgs/$orgId"
										params={{ orgId: event.orgId }}
										className="hover:underline"
									>
										{event.orgId}
									</Link>
								) : (
									"—"
								)}
							</TableCell>
							{onPageChange && (
								<>
									<TableCell
										className="max-w-36 truncate text-xs"
										title={event.targetId ?? undefined}
									>
										{event.targetType} {event.targetId}
									</TableCell>
									<TableCell
										className="max-w-28 truncate font-mono text-xs"
										title={event.requestId ?? undefined}
									>
										{event.requestId ?? "—"}
									</TableCell>
								</>
							)}
							<TableCell className="text-right text-xs text-muted-foreground">
								{onPageChange ? (
									formatDateTime(event.createdAt)
								) : (
									<time
										title={formatDateTime(event.createdAt)}
										dateTime={event.createdAt}
									>
										{formatRelativeTime(event.createdAt)}
									</time>
								)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
			{onPageChange && (
				<TablePagination
					page={page}
					total={data.total}
					totalPages={pageCount(data)}
					onPageChange={onPageChange}
				/>
			)}
		</>
	);
}

export function RecentAudit() {
	const { t } = useTranslation();
	return (
		<Card>
			<CardHeader>
				<CardTitle>{t("opsConsole.recent")}</CardTitle>
				<CardAction>
					<Link
						to="/admin/audit"
						className={buttonVariants({ variant: "ghost", size: "sm" })}
					>
						{t("nav.adminAudit")}
						<ArrowRight />
					</Link>
				</CardAction>
			</CardHeader>
			<CardContent>
				<AuditRows />
			</CardContent>
		</Card>
	);
}

const idFields = ["actorId", "orgId", "targetId", "requestId"] as const;

export function PlatformAudit() {
	const { t } = useTranslation();
	useDocumentTitle(t("nav.adminAudit"));
	const [page, setPage] = useState(1);
	const [filters, setFilters] = useState<AuditFilters>({});
	const [draft, setDraft] = useState<AuditFilters>(filters);
	const [exporting, setExporting] = useState(false);
	function apply(next: AuditFilters) {
		setFilters(next);
		setDraft(next);
		setPage(1);
	}
	const invalid = !!(draft.from && draft.to && draft.from > draft.to);
	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1 className="text-2xl font-semibold tracking-tight">
					{t("nav.adminAudit")}
				</h1>
				<Button
					variant="outline"
					disabled={exporting || filters !== draft}
					onClick={() => {
						setExporting(true);
						void exportAudit(filters)
							.catch((error: unknown) => toastApiError(t, error))
							.finally(() => setExporting(false));
					}}
				>
					<Download />
					{t("audit.export")}
				</Button>
			</div>
			<form
				className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
				onSubmit={(e) => {
					e.preventDefault();
					if (!invalid) apply(draft);
				}}
			>
				<label htmlFor="action" className="grid gap-1.5 text-xs font-medium">
					{t("audit.action")}
					<Select
						value={draft.action ?? "all"}
						onValueChange={(value) =>
							setDraft({
								...draft,
								action: AUDIT_ACTIONS.find((a) => a === value),
							})
						}
					>
						<SelectTrigger id="action" className="w-full">
							<SelectValue>
								{draft.action
									? t(`audit.actions.${draft.action}`)
									: t("audit.allActions")}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">{t("audit.allActions")}</SelectItem>
							{AUDIT_ACTIONS.map((a) => (
								<SelectItem key={a} value={a}>
									{t(`audit.actions.${a}`)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</label>
				<label htmlFor="result" className="grid gap-1.5 text-xs font-medium">
					{t("audit.result")}
					<Select
						value={draft.result ?? "all"}
						onValueChange={(value) =>
							setDraft({
								...draft,
								result: AUDIT_RESULTS.find((r) => r === value),
							})
						}
					>
						<SelectTrigger id="result" className="w-full">
							<SelectValue>
								{draft.result
									? t(`opsConsole.${draft.result}`)
									: t("common.all")}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">{t("common.all")}</SelectItem>
							{AUDIT_RESULTS.map((r) => (
								<SelectItem key={r} value={r}>
									{t(`opsConsole.${r}`)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</label>
				{(["from", "to"] as const).map((field) => (
					<label
						htmlFor={field}
						className="grid min-w-0 gap-1.5 text-xs font-medium"
						key={field}
					>
						{t(`audit.${field}`)}
						<Input
							id={field}
							type="datetime-local"
							aria-invalid={invalid}
							onChange={(e) =>
								setDraft({
									...draft,
									[field]: e.target.value
										? new Date(e.target.value).toISOString()
										: undefined,
								})
							}
						/>
					</label>
				))}
				{idFields.map((field) => (
					<label
						htmlFor={field}
						key={field}
						className="grid gap-1.5 text-xs font-medium"
					>
						{t(`opsConsole.${field}`)}
						<Input
							id={field}
							type="text"
							maxLength={field === "requestId" ? 128 : 200}
							value={draft[field] ?? ""}
							onChange={(e) =>
								setDraft({
									...draft,
									[field]: e.target.value.trim() || undefined,
								})
							}
						/>
					</label>
				))}
				<div className="col-span-full flex items-center justify-end gap-2">
					{invalid && (
						<p className="text-xs text-destructive">
							{t("opsConsole.invalidRange")}
						</p>
					)}
					<Button type="reset" variant="ghost" onClick={() => apply({})}>
						{t("common.clear")}
					</Button>
					<Button type="submit" disabled={invalid}>
						{t("opsConsole.apply")}
					</Button>
				</div>
			</form>
			<AuditRows filters={filters} page={page} onPageChange={setPage} />
		</div>
	);
}
