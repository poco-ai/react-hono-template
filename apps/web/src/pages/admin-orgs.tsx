import type {
	AdminOrgDto,
	ListAdminOrgsDto,
} from "@api/core/dto/admin-org.dto";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@workspace/ui/components/input-group";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@workspace/ui/components/table";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { MutationError } from "@/components/mutation-error";
import { TablePagination } from "@/components/table-pagination";
import {
	adminOrganizationsQuery,
	useFreezeOrganization,
	useUnfreezeOrganization,
} from "@/features/admin/data";
import { getAdminDetailLink, webAdminOrgActions } from "@/features/registry";

import { apiErrorMessage } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { pageCount } from "@/lib/pagination";
import { useDocumentTitle } from "@/lib/use-document-title";

export function AdminOrgsPage() {
	const Details = getAdminDetailLink();
	const { t } = useTranslation();
	useDocumentTitle(t("adminOrgs.title"));
	const { page = 1, search = "" } = useSearch({ from: "/_auth/admin/orgs" });
	const navigate = useNavigate({ from: "/admin/orgs" });

	const [searchInput, setSearchInput] = useState(search);
	const [freezeTarget, setFreezeTarget] = useState<AdminOrgDto | null>(null);

	useEffect(() => {
		setSearchInput(search);
	}, [search]);

	useEffect(() => {
		const trimmed = searchInput.trim();
		if (trimmed === search) return;
		const timer = setTimeout(() => {
			navigate({
				search: { page: 1, search: trimmed || undefined },
				replace: true,
			});
		}, 300);
		return () => clearTimeout(timer);
	}, [searchInput, search, navigate]);

	const orgsQuery = useQuery(adminOrganizationsQuery(page, search));

	const freezeMutation = useFreezeOrganization({
		onSuccess: () => {
			setFreezeTarget(null);
		},
	});
	const unfreezeMutation = useUnfreezeOrganization({});

	const clearSearch = () => {
		setSearchInput("");
		if (search) {
			navigate({ search: { page: 1, search: undefined }, replace: true });
		}
	};

	const gotoPage = (next: number) =>
		navigate({ search: (prev) => ({ ...prev, page: next }) });

	const result: ListAdminOrgsDto | undefined = orgsQuery.data;
	const totalPages = result ? pageCount(result) : 1;
	const listEmpty = !orgsQuery.isPending && result?.items.length === 0;

	useEffect(() => {
		if (result && page > totalPages) {
			navigate({ search: (prev) => ({ ...prev, page: totalPages }) });
		}
	}, [result, page, totalPages, navigate]);

	const mutating = freezeMutation.isPending || unfreezeMutation.isPending;
	const mutationError = freezeMutation.error ?? unfreezeMutation.error;

	return (
		<div className="flex flex-col gap-6">
			<h1 className="text-2xl font-semibold tracking-tight">
				{t("adminOrgs.title")}
			</h1>
			<Card>
				<CardHeader>
					<CardTitle>{t("adminOrgs.title")}</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					<InputGroup className="max-w-xs">
						<InputGroupInput
							placeholder={t("adminOrgs.searchPlaceholder")}
							value={searchInput}
							onChange={(e) => setSearchInput(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									clearSearch();
								}
							}}
						/>
						{searchInput && (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label={t("common.clear")}
									onClick={clearSearch}
								>
									<X />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>

					{mutationError && <MutationError error={mutationError} />}

					<Table>
						{!listEmpty && (
							<TableHeader>
								<TableRow>
									<TableHead>{t("adminOrgs.org")}</TableHead>
									<TableHead className="hidden sm:table-cell">
										{t("adminOrgs.plan")}
									</TableHead>
									<TableHead className="hidden sm:table-cell">
										{t("adminOrgs.members")}
									</TableHead>
									<TableHead className="hidden md:table-cell">
										{t("adminOrgs.issues")}
									</TableHead>
									<TableHead className="hidden lg:table-cell">
										{t("adminOrgs.created")}
									</TableHead>
									<TableHead className="hidden md:table-cell">
										{t("adminOrgs.status")}
									</TableHead>
									<TableHead className="text-right">
										{t("adminOrgs.actions")}
									</TableHead>
								</TableRow>
							</TableHeader>
						)}
						<TableBody>
							{result?.items.map((org) => (
								<TableRow key={org.id}>
									<TableCell>
										<div className="font-medium">{org.name}</div>
										<div className="text-muted-foreground text-xs font-mono">
											{org.slug}
										</div>
									</TableCell>
									<TableCell className="hidden sm:table-cell">
										{org.plan === "pro" ? (
											<Badge className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
												{t("adminOrgs.planPro")}
											</Badge>
										) : (
											<Badge variant="outline">{t("adminOrgs.planFree")}</Badge>
										)}
									</TableCell>
									<TableCell className="hidden sm:table-cell">
										{org.members}
									</TableCell>
									<TableCell className="hidden md:table-cell">
										{org.issues}
									</TableCell>
									<TableCell className="hidden text-muted-foreground text-xs lg:table-cell">
										{formatDate(org.createdAt)}
									</TableCell>
									<TableCell className="hidden md:table-cell">
										{org.frozen ? (
											<Badge variant="destructive">
												{t("adminOrgs.frozen")}
											</Badge>
										) : (
											<Badge variant="outline">{t("adminOrgs.active")}</Badge>
										)}
									</TableCell>
									<TableCell className="text-right">
										<div className="flex justify-end gap-2">
											{Details && <Details kind="org" id={org.id} />}
											{webAdminOrgActions().map(({ id, component: Action }) => (
												<Action key={id} org={org} />
											))}
											{org.frozen ? (
												<Button
													variant="outline"
													size="sm"
													disabled={mutating}
													onClick={() => unfreezeMutation.mutate(org.id)}
												>
													{t("adminOrgs.unfreeze")}
												</Button>
											) : (
												<Button
													variant="destructive"
													size="sm"
													disabled={mutating}
													onClick={() => setFreezeTarget(org)}
												>
													{t("adminOrgs.freeze")}
												</Button>
											)}
										</div>
									</TableCell>
								</TableRow>
							))}
							{orgsQuery.isPending && (
								<TableRow>
									<TableCell
										colSpan={7}
										className="text-muted-foreground h-16 text-center"
									>
										{t("common.loading")}
									</TableCell>
								</TableRow>
							)}
							{orgsQuery.isError && (
								<TableRow>
									<TableCell
										colSpan={7}
										className="text-center text-destructive"
									>
										{apiErrorMessage(t, orgsQuery.error)}
									</TableCell>
								</TableRow>
							)}
							{listEmpty && (
								<TableRow>
									<TableCell colSpan={7} className="p-0">
										<EmptyState title={t("admin.noResults")} />
									</TableCell>
								</TableRow>
							)}
						</TableBody>
					</Table>

					<div className="text-muted-foreground flex items-center justify-between text-sm">
						<span>
							{result ? t("adminOrgs.orgCount", { total: result.total }) : ""}
						</span>
						<TablePagination
							page={page}
							total={result?.total}
							totalPages={totalPages}
							onPageChange={gotoPage}
							disabled={orgsQuery.isPending}
						/>
					</div>
				</CardContent>

				<ConfirmDialog
					open={freezeTarget !== null}
					onOpenChange={(open) => !open && setFreezeTarget(null)}
					title={t("adminOrgs.freezeTitle")}
					description={t("adminOrgs.freezeDescription", {
						name: freezeTarget?.name ?? "",
					})}
					confirmLabel={t("adminOrgs.freeze")}
					pending={freezeMutation.isPending}
					error={freezeMutation.error}
					onConfirm={() => {
						if (freezeTarget) freezeMutation.mutate(freezeTarget.id);
					}}
				/>
			</Card>
		</div>
	);
}
