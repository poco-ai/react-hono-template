import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge } from "@workspace/ui/components/badge";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
	ArrowLeft,
	ArrowUpRight,
	Building2,
	Clock3,
	UserRound,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { MutationError } from "@/components/mutation-error";
import { TablePagination } from "@/components/table-pagination";
import { getAdminViewAs } from "@/features/registry";
import { formatBytes, formatDateTime } from "@/lib/format";
import { pageCount } from "@/lib/pagination";
import { useDocumentTitle } from "@/lib/use-document-title";
import { EventTitle } from "./audit";
import { orgQuery, profileQuery, timelineQuery } from "./data";

export function DetailLink({ kind, id }: { kind: "user" | "org"; id: string }) {
	const { t } = useTranslation();
	const props = {
		className: buttonVariants({ variant: "ghost", size: "sm" }),
		children: (
			<>
				{t("opsConsole.details")}
				<ArrowUpRight />
			</>
		),
	};
	return kind === "user" ? (
		<Link
			to="/admin/users/$id"
			params={{ id }}
			onClick={(e) => e.stopPropagation()}
			{...props}
		/>
	) : (
		<Link to="/admin/orgs/$orgId" params={{ orgId: id }} {...props} />
	);
}

function Timeline(scope: { userId?: string; orgId?: string }) {
	const { t } = useTranslation();
	const query = useInfiniteQuery(timelineQuery(scope));
	const items = query.data?.pages.flatMap((page) => page.items);
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<Clock3 className="size-4" />
					{t("opsConsole.timeline")}
				</CardTitle>
			</CardHeader>
			<CardContent className="space-y-3">
				{query.isPending && <Skeleton className="h-28" />}
				<MutationError error={query.error} />
				{!query.isError && items?.length === 0 && (
					<p className="text-muted-foreground">{t("activity.empty")}</p>
				)}
				<ol className="ml-1 border-l">
					{items?.map((item) => (
						<li
							key={item.id}
							className="relative flex flex-wrap items-center justify-between gap-1 py-2 pl-4"
						>
							<span className="absolute -left-1 top-3.5 size-2 rounded-full bg-muted-foreground ring-4 ring-card" />
							<span className="flex items-center gap-2">
								<EventTitle action={item.action} />
								{item.denied && (
									<Badge variant="destructive">{t("opsConsole.denied")}</Badge>
								)}
							</span>
							<time
								dateTime={item.at}
								className="text-xs text-muted-foreground tabular-nums"
							>
								{formatDateTime(item.at)}
							</time>
						</li>
					))}
				</ol>
				{query.hasNextPage && (
					<Button
						className="w-full"
						size="sm"
						variant="outline"
						disabled={query.isFetchingNextPage}
						onClick={() => void query.fetchNextPage()}
					>
						{t("common.loadMore")}
					</Button>
				)}
			</CardContent>
		</Card>
	);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-wrap justify-between gap-1 py-1.5">
			<dt className="text-muted-foreground">{label}</dt>
			<dd className="min-w-0 wrap-anywhere text-right font-medium tabular-nums">
				{children}
			</dd>
		</div>
	);
}
function Role({ value }: { value: string }) {
	const { t } = useTranslation();
	return value === "owner" || value === "admin" || value === "member"
		? t(`members.roles.${value}`)
		: value;
}
function Back({ kind }: { kind: "user" | "org" }) {
	const { t } = useTranslation();
	return (
		<Link
			to={kind === "user" ? "/admin/users" : "/admin/orgs"}
			className="inline-flex items-center gap-2 self-start text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft className="size-4" />
			{kind === "user" ? t("adminUsers.title") : t("adminOrgs.title")}
		</Link>
	);
}
function Heading({
	name,
	status,
	actions,
}: {
	name: string;
	status: string;
	actions?: ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-3">
			<div className="flex min-w-0 items-center gap-2">
				<h1 className="truncate text-2xl font-semibold tracking-tight">
					{name}
				</h1>
				<Badge variant="secondary">{status}</Badge>
			</div>
			{actions}
		</div>
	);
}

export function UserDetails({ id }: { id: string }) {
	const { t } = useTranslation();
	useDocumentTitle(t("opsConsole.userDetails"));
	const [orgId, setOrgId] = useState<string | null>(null);
	const { data: user, error, isPending } = useQuery(profileQuery(id));
	const org =
		user?.memberships.find((m) => m.id === orgId) ?? user?.memberships[0];
	const ViewAs = getAdminViewAs();
	const admin = user?.role?.split(",").some((role) => role.trim() === "admin");
	return (
		<div className="flex flex-col gap-5">
			<Back kind="user" />
			<MutationError error={error} />
			{isPending && <Skeleton className="h-56" />}
			{user && (
				<>
					<Heading
						name={user.name}
						status={
							user.banned ? t("adminUsers.banned") : t("adminUsers.active")
						}
						actions={
							ViewAs && org && !admin && !user.banned ? (
								<ViewAs userId={id} orgId={org.id} />
							) : null
						}
					/>
					<div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
						<div className="space-y-4">
							<Card>
								<CardHeader>
									<CardTitle className="flex items-center gap-2">
										<UserRound className="size-4" />
										{t("opsConsole.userDetails")}
									</CardTitle>
								</CardHeader>
								<CardContent>
									<dl>
										<Fact label="ID">{id}</Fact>
										<Fact label={t("common.role")}>
											{admin
												? t("adminUsers.roles.admin")
												: t("adminUsers.roles.user")}
										</Fact>
										<Fact label={t("common.email")}>
											{user.emailVerified
												? t("opsConsole.verified")
												: t("opsConsole.unverified")}
										</Fact>
										<Fact label={t("opsConsole.providers")}>
											{user.providers
												.map((p) =>
													p === "credential" ? t("common.password") : p,
												)
												.join(", ") || "—"}
										</Fact>
										<Fact label={t("adminUsers.created")}>
											{formatDateTime(user.createdAt)}
										</Fact>
										<Fact label={t("opsConsole.session")}>
											{formatDateTime(user.lastSession) || "—"}
										</Fact>
									</dl>
								</CardContent>
							</Card>
							<Card>
								<CardHeader>
									<CardTitle className="flex items-center gap-2">
										<Building2 className="size-4" />
										{t("opsConsole.memberships", {
											count: user.memberships.length,
										})}
									</CardTitle>
								</CardHeader>
								<CardContent className="space-y-3">
									{org ? (
										<>
											<Select value={org.id} onValueChange={setOrgId}>
												<SelectTrigger
													aria-label={t("adminOrgs.org")}
													className="w-full"
												>
													<SelectValue>{org.name}</SelectValue>
												</SelectTrigger>
												<SelectContent>
													{user.memberships.map((m) => (
														<SelectItem key={m.id} value={m.id}>
															{m.name}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											<dl>
												<Fact label={t("common.role")}>
													<Role value={org.role} />
												</Fact>
												<Fact label={t("adminOrgs.status")}>
													{org.frozen
														? t("adminOrgs.frozen")
														: t("adminOrgs.active")}
												</Fact>
											</dl>
											<Link
												to="/admin/orgs/$orgId"
												params={{ orgId: org.id }}
												className={buttonVariants({
													variant: "outline",
													className: "w-full",
												})}
											>
												{t("opsConsole.orgDetails")}
												<ArrowUpRight />
											</Link>
										</>
									) : (
										<p className="text-muted-foreground">
											{t("opsConsole.noOrg")}
										</p>
									)}
								</CardContent>
							</Card>
						</div>
						<Timeline userId={id} orgId={org?.id} />
					</div>
				</>
			)}
		</div>
	);
}

export function OrgDetails({ orgId }: { orgId: string }) {
	const { t } = useTranslation();
	useDocumentTitle(t("opsConsole.orgDetails"));
	const [page, setPage] = useState(1);
	const { data: org, error, isPending } = useQuery(orgQuery(orgId, page));
	const plan = org?.plan;
	const ai = org?.ai;
	return (
		<div className="flex flex-col gap-5">
			<Back kind="org" />
			<MutationError error={error} />
			{isPending && <Skeleton className="h-56" />}
			{org && (
				<>
					<Heading
						name={org.name}
						status={org.frozen ? t("adminOrgs.frozen") : t("adminOrgs.active")}
					/>
					<div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
						<div className="space-y-4">
							<Card>
								<CardHeader>
									<CardTitle>{t("opsConsole.orgDetails")}</CardTitle>
								</CardHeader>
								<CardContent>
									<dl>
										<Fact label="ID">{org.id}</Fact>
										<Fact label={t("adminOrgs.created")}>
											{formatDateTime(org.createdAt)}
										</Fact>
										{plan === "unavailable" ? (
											<Fact label={t("adminOrgs.plan")}>
												{t("opsConsole.unavailable")}
											</Fact>
										) : (
											plan && (
												<>
													<Fact label={t("adminOrgs.plan")}>
														{plan.plan === "pro"
															? t("adminOrgs.planPro")
															: t("adminOrgs.planFree")}{" "}
														· {t(`opsConsole.sources.${plan.source}`)}
													</Fact>
													{plan.status && (
														<Fact label={t("opsConsole.subscription")}>
															{plan.status === "active"
																? t("adminOrgs.active")
																: plan.status}
														</Fact>
													)}
													{plan.updatedAt && (
														<Fact label={t("opsConsole.updated")}>
															{formatDateTime(plan.updatedAt)}
														</Fact>
													)}
													{plan.currentPeriodEnd && (
														<Fact label={t("opsConsole.period")}>
															{formatDateTime(plan.currentPeriodEnd)}
														</Fact>
													)}
													<Fact label={t("opsConsole.credits")}>
														{plan.credits.toLocaleString()}
													</Fact>
													{plan.meters.map((m) => {
														const format =
															m.unit === "bytes"
																? formatBytes
																: (v: number) => v.toLocaleString();
														return (
															<Fact
																key={m.meter}
																label={
																	m.unit === "bytes"
																		? t("opsConsole.storage")
																		: t("opsConsole.tokens")
																}
															>
																{format(m.used)}
																{" / "}
																{m.included < 0 ? "∞" : format(m.included)}
															</Fact>
														);
													})}
												</>
											)
										)}
										{ai &&
											(ai === "unavailable" ? (
												<Fact label={t("opsConsole.ai")}>
													{t("opsConsole.unavailable")}
												</Fact>
											) : (
												<>
													<Fact label={t("opsConsole.ai")}>
														{ai.requests.toLocaleString()}
													</Fact>
													<Fact label={t("opsConsole.monthTokens")}>
														{(
															ai.inputTokens + ai.outputTokens
														).toLocaleString()}
													</Fact>
												</>
											))}
									</dl>
								</CardContent>
							</Card>
							<Card>
								<CardHeader>
									<CardTitle>
										{t("adminOrgs.members")} · {org.members.total}
									</CardTitle>
								</CardHeader>
								<CardContent className="space-y-3">
									<div className="divide-y">
										{org.members.items.map((m) => (
											<Link
												key={m.id}
												to="/admin/users/$id"
												params={{ id: m.id }}
												className="flex items-center justify-between gap-2 py-2 hover:underline"
											>
												<span className="truncate">{m.name}</span>
												<span className="flex items-center gap-1 text-xs text-muted-foreground">
													<Role value={m.role} />
													<ArrowUpRight className="size-3" />
												</span>
											</Link>
										))}
									</div>
									<TablePagination
										page={page}
										total={org.members.total}
										totalPages={pageCount(org.members)}
										onPageChange={setPage}
									/>
								</CardContent>
							</Card>
						</div>
						<Timeline orgId={orgId} />
					</div>
				</>
			)}
		</div>
	);
}
