"use client";

import {
	DEFAULT_TABLE_SEARCH_DEBOUNCE_MS,
	getClampedTablePageIndex,
} from "@better-auth-ui/core";
import type {
	AdminAuthClient,
	AdminListUsersParams,
	AdminUser,
} from "@better-auth-ui/core/plugins/admin";
import { useAuth, useAuthPlugin } from "@better-auth-ui/react";
import { useAdminUsers } from "@better-auth-ui/react/plugins/admin";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { keepPreviousData } from "@tanstack/react-query";
import type { SortingState } from "@tanstack/react-table";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@workspace/ui/components/input-group";
import {
	Pagination,
	PaginationContent,
	PaginationItem,
} from "@workspace/ui/components/pagination";
import {
	Select,
	SelectContent,
	SelectGroup,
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
import {
	ArrowDownIcon,
	ArrowUpIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	SearchIcon,
	ShieldAlertIcon,
	UserPlusIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { UserAvatar } from "@/components/auth/user/user-avatar";
import { getAdminDetailLink } from "@/features/registry";
import { adminPlugin } from "@/lib/auth/admin-plugin";
import { useServerTableState } from "../server-table-state";
import { AdminState, skeletonRowIds } from "./admin-state";
import { createAdminColumnHelper, useAdminTable } from "./admin-table";
import { formatDate, useAdminPermission } from "./admin-user-policy";
import { CreateUserDialog } from "./create-user-dialog";
import { UserInspector } from "./user-inspector";

export type AdminSearchState = {
	page?: number;
	search?: string;
	field?: "email" | "name";
	operator?: "contains" | "starts_with" | "ends_with";
	status?: "all" | "active" | "banned";
	sort?: "createdAt" | "name";
	direction?: "asc" | "desc";
};

type SearchField = "email" | "name";
type SearchOperator = "contains" | "ends_with" | "starts_with";
type StatusFilter = "all" | "active" | "banned";

export type AdminUsersProps = {
	className?: string;
	search?: AdminSearchState;
	onSearchChange?: (search: AdminSearchState) => void;
	onSelectedUserIdChange?: (userId: string | undefined) => void;
	selectedUserId?: string;
};

const adminColumnHelper = createAdminColumnHelper<AdminUser>();
const adminColumns = adminColumnHelper.columns([
	adminColumnHelper.accessor("name", { id: "name" }),
	adminColumnHelper.accessor("role", {
		id: "role",
		enableSorting: false,
	}),
	adminColumnHelper.accessor("banned", {
		id: "status",
		enableSorting: false,
	}),
	adminColumnHelper.accessor((user) => new Date(user.createdAt).getTime(), {
		id: "createdAt",
	}),
]);
const EMPTY_USERS: AdminUser[] = [];
const INITIAL_ADMIN_SORTING: SortingState = [{ id: "createdAt", desc: true }];

/** Server-paginated user management with optional controlled inspector state. */
export function AdminUsers({
	className,
	search = {},
	onSearchChange,
	onSelectedUserIdChange,
	selectedUserId: controlledSelectedUserId,
}: AdminUsersProps) {
	const Details = getAdminDetailLink();
	const auth = useAuth<AdminAuthClient>();
	const config = useAuthPlugin(adminPlugin);
	const { localization } = config;
	const [localSelectedUserId, setLocalSelectedUserId] = useState<string>();
	const tableState = useServerTableState({
		initialSorting: INITIAL_ADMIN_SORTING,
		pageSize: config.pageSize,
	});
	const { columnFilters, globalFilter, pagination, setPagination, sorting } =
		tableState;
	const searchField = search.field ?? "email";
	const searchOperator = search.operator ?? "contains";
	const setSearchField = (field: SearchField) =>
		onSearchChange?.({ ...search, field, page: 1 });
	const setSearchOperator = (operator: SearchOperator) =>
		onSearchChange?.({ ...search, operator, page: 1 });
	const syncing = useRef(false);
	const searchRef = useRef(search);
	const onSearchRef = useRef(onSearchChange);
	searchRef.current = search;
	onSearchRef.current = onSearchChange;
	useEffect(() => {
		syncing.current = true;
		tableState.atoms.globalFilter.set(search.search ?? "");
		tableState.atoms.columnFilters.set(
			search.status && search.status !== "all"
				? [{ id: "status", value: search.status }]
				: [],
		);
		tableState.atoms.sorting.set([
			{ id: search.sort ?? "createdAt", desc: search.direction !== "asc" },
		]);
		tableState.atoms.pagination.set({
			pageIndex: (search.page ?? 1) - 1,
			pageSize: config.pageSize,
		});
		syncing.current = false;
	}, [
		search.search,
		search.status,
		search.sort,
		search.direction,
		search.page,
		config.pageSize,
		tableState.atoms,
	]);
	useEffect(() => {
		const changed = () => {
			if (syncing.current) return;
			const atoms = tableState.atoms;
			const sort = atoms.sorting.get()[0];
			onSearchRef.current?.({
				...searchRef.current,
				page: atoms.pagination.get().pageIndex + 1,
				search: atoms.globalFilter.get() || undefined,
				status: atoms.columnFilters.get().find((f) => f.id === "status")
					?.value as StatusFilter | undefined,
				sort: sort?.id === "name" ? "name" : "createdAt",
				direction: sort?.desc ? "desc" : "asc",
			});
		};
		const subscriptions = [
			tableState.atoms.columnFilters.subscribe(changed),
			tableState.atoms.globalFilter.subscribe(changed),
			tableState.atoms.pagination.subscribe(changed),
			tableState.atoms.sorting.subscribe(changed),
		];
		return () => {
			for (const subscription of subscriptions) subscription.unsubscribe();
		};
	}, [tableState.atoms]);
	const [createOpen, setCreateOpen] = useState(false);
	const [debouncedSearch] = useDebouncedValue(globalFilter.trim(), {
		wait: DEFAULT_TABLE_SEARCH_DEBOUNCE_MS,
	});
	const status = String(
		columnFilters.find((filter) => filter.id === "status")?.value ?? "all",
	) as StatusFilter;
	const searchFieldItems = [
		{ label: localization.email, value: "email" },
		{ label: localization.name, value: "name" },
	];
	const searchOperatorItems = [
		{ label: localization.searchContains, value: "contains" },
		{ label: localization.startsWith, value: "starts_with" },
		{ label: localization.endsWith, value: "ends_with" },
	];
	const statusItems = [
		{ label: localization.filterAllStatuses, value: "all" },
		{ label: localization.active, value: "active" },
		{ label: localization.banned, value: "banned" },
	];
	const primarySort = sorting[0];
	const sortBy = primarySort?.id === "name" ? "name" : "createdAt";
	const sortDirection = primarySort?.desc ? "desc" : "asc";
	const isSelectionControlled = onSelectedUserIdChange !== undefined;
	const selectedUserId = isSelectionControlled
		? controlledSelectedUserId
		: localSelectedUserId;

	const setSelectedUserId = (userId: string | undefined) => {
		if (!isSelectionControlled) setLocalSelectedUserId(userId);
		onSelectedUserIdChange?.(userId);
	};

	const params = useMemo<AdminListUsersParams>(
		() => ({
			limit: pagination.pageSize,
			offset: pagination.pageIndex * pagination.pageSize,
			searchField,
			searchOperator,
			searchValue: debouncedSearch || undefined,
			sortBy,
			sortDirection,
			...(status === "all"
				? {}
				: {
						filterField: "banned",
						filterOperator: "eq" as const,
						filterValue: status === "banned",
					}),
		}),
		[
			debouncedSearch,
			pagination.pageIndex,
			pagination.pageSize,
			searchField,
			searchOperator,
			sortBy,
			sortDirection,
			status,
		],
	);
	const permission = useAdminPermission(auth.authClient, { user: ["list"] });
	const users = useAdminUsers(auth.authClient, {
		enabled: permission.data?.success === true,
		params,
		placeholderData: keepPreviousData,
	});
	const canCreate = useAdminPermission(auth.authClient, { user: ["create"] });
	const canGet = useAdminPermission(auth.authClient, { user: ["get"] });

	const total = users.data?.total ?? 0;

	useEffect(() => {
		if (!users.isSuccess || users.isPlaceholderData) return;
		const pageIndex = getClampedTablePageIndex(
			pagination.pageIndex,
			pagination.pageSize,
			total,
		);
		if (pageIndex !== pagination.pageIndex) {
			setPagination((current) => ({ ...current, pageIndex }));
		}
	}, [
		pagination.pageIndex,
		pagination.pageSize,
		setPagination,
		total,
		users.isSuccess,
		users.isPlaceholderData,
	]);
	const table = useAdminTable(
		{
			atoms: tableState.atoms,
			columns: adminColumns,
			data: users.data?.users ?? EMPTY_USERS,
			getRowId: (user) => user.id,
			manualFiltering: true,
			manualPagination: true,
			manualSorting: true,
			rowCount: total,
		},
		() => null,
	);
	const from = total ? pagination.pageIndex * pagination.pageSize + 1 : 0;
	const to = Math.min(total, (pagination.pageIndex + 1) * pagination.pageSize);

	return (
		<section className={className}>
			<div className="flex flex-col gap-4">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
					<div className="flex flex-col gap-1">
						<h1 className="text-xl font-semibold tracking-tight">
							{localization.users}
						</h1>
					</div>
					{canCreate.isPending ? (
						<Skeleton className="h-8 w-28" />
					) : canCreate.data?.success ? (
						<Button onClick={() => setCreateOpen(true)}>
							<UserPlusIcon />
							{localization.createUser}
						</Button>
					) : null}
				</div>

				<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[9rem_10rem_minmax(14rem,1fr)_10rem]">
					<Select
						items={searchFieldItems}
						value={searchField}
						onValueChange={(value) => {
							if (!value) return;
							setSearchField(value as SearchField);
						}}
					>
						<SelectTrigger
							aria-label={localization.search}
							className="w-full sm:w-36"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{searchFieldItems.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
					<Select
						items={searchOperatorItems}
						value={searchOperator}
						onValueChange={(value) => {
							if (!value) return;
							setSearchOperator(value as SearchOperator);
						}}
					>
						<SelectTrigger aria-label={localization.searchOperator}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{searchOperatorItems.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
					<InputGroup>
						<InputGroupAddon>
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							aria-label={
								searchField === "email"
									? localization.searchByEmail
									: localization.searchByName
							}
							onChange={(event) => {
								table.setGlobalFilter(event.target.value);
							}}
							placeholder={
								searchField === "email"
									? localization.searchByEmail
									: localization.searchByName
							}
							value={globalFilter}
						/>
					</InputGroup>
					<Select
						items={statusItems}
						value={status}
						onValueChange={(value) => {
							if (!value) return;
							table
								.getColumn("status")
								?.setFilterValue(value === "all" ? undefined : value);
						}}
					>
						<SelectTrigger
							aria-label={localization.status}
							className="w-full sm:w-36"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								{statusItems.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				</div>

				{permission.isPending ? (
					<UserTableSkeleton />
				) : !permission.data?.success ? (
					<AdminState
						icon={<ShieldAlertIcon />}
						title={localization.accessDenied}
						description={localization.accessDeniedDescription}
					/>
				) : users.isError ? (
					<AdminState
						icon={<ShieldAlertIcon />}
						title={localization.loadUsersError}
						description={localization.loadUsersErrorDescription}
						action={
							<Button variant="outline" onClick={() => users.refetch()}>
								{localization.retry}
							</Button>
						}
					/>
				) : (
					<div className="overflow-hidden rounded-lg border">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>
										<SortButton
											onClick={table
												.getColumn("name")
												?.getToggleSortingHandler()}
											sorted={table.getColumn("name")?.getIsSorted() ?? false}
										>
											{localization.name}
										</SortButton>
									</TableHead>
									<TableHead className="hidden md:table-cell">
										{localization.role}
									</TableHead>
									<TableHead>{localization.status}</TableHead>
									<TableHead className="hidden lg:table-cell">
										<SortButton
											onClick={table
												.getColumn("createdAt")
												?.getToggleSortingHandler()}
											sorted={
												table.getColumn("createdAt")?.getIsSorted() ?? false
											}
										>
											{localization.created}
										</SortButton>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{users.isPending ? (
									<UserRowsSkeleton />
								) : table.getRowModel().rows.length ? (
									table.getRowModel().rows.map((row) => {
										const user = row.original;
										return (
											<TableRow
												key={row.id}
												aria-selected={selectedUserId === user.id}
												className={
													canGet.data?.success ? "cursor-pointer" : undefined
												}
												onClick={
													canGet.data?.success
														? (e) => {
																if (
																	!(
																		e.target instanceof Element &&
																		e.target.closest("a,button")
																	)
																)
																	setSelectedUserId(user.id);
															}
														: undefined
												}
											>
												<TableCell>
													<div className="flex items-center gap-3">
														<UserAvatar className="size-8" user={user} />
														<div className="min-w-0">
															{canGet.data?.success ? (
																<Button
																	className="h-auto min-w-0 justify-start p-0 font-medium"
																	onClick={(event) => {
																		event.stopPropagation();
																		setSelectedUserId(user.id);
																	}}
																	variant="link"
																>
																	<span className="truncate">{user.name}</span>
																</Button>
															) : (
																<span className="truncate">{user.name}</span>
															)}
															<div className="truncate text-xs text-muted-foreground">
																{user.email}
															</div>
														</div>
														{Details && <Details kind="user" id={user.id} />}
													</div>
												</TableCell>
												<TableCell className="hidden md:table-cell">
													<Badge variant="outline">
														{user.role ?? config.defaultRole}
													</Badge>
												</TableCell>
												<TableCell>
													<Badge
														variant={user.banned ? "destructive" : "secondary"}
													>
														{user.banned
															? localization.banned
															: localization.active}
													</Badge>
												</TableCell>
												<TableCell className="hidden text-muted-foreground lg:table-cell">
													{formatDate(user.createdAt)}
												</TableCell>
											</TableRow>
										);
									})
								) : (
									<TableRow>
										<TableCell colSpan={4} className="h-40 text-center">
											<strong className="block font-medium">
												{localization.noUsers}
											</strong>
											<span className="text-muted-foreground">
												{localization.noUsersDescription}
											</span>
										</TableCell>
									</TableRow>
								)}
							</TableBody>
						</Table>
					</div>
				)}

				<div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
					<span>
						{localization.usersPaginationRange
							.replace("{{from}}", String(from))
							.replace("{{to}}", String(to))
							.replace("{{total}}", String(total))}
					</span>
					<Pagination className="mx-0 w-auto">
						<PaginationContent>
							<PaginationItem>
								<Button
									aria-label={localization.previousPage}
									disabled={!table.getCanPreviousPage() || users.isFetching}
									onClick={() => table.previousPage()}
									size="icon-sm"
									variant="outline"
								>
									<ChevronLeftIcon />
								</Button>
							</PaginationItem>
							<PaginationItem>
								<Button
									aria-label={localization.nextPage}
									disabled={!table.getCanNextPage() || users.isFetching}
									onClick={() => table.nextPage()}
									size="icon-sm"
									variant="outline"
								>
									<ChevronRightIcon />
								</Button>
							</PaginationItem>
						</PaginationContent>
					</Pagination>
				</div>
			</div>

			<CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} />
			<UserInspector
				canGetUser={canGet.data?.success === true}
				open={Boolean(selectedUserId) && canGet.data?.success === true}
				onOpenChange={(open) => !open && setSelectedUserId(undefined)}
				userId={selectedUserId}
			/>
		</section>
	);
}

function SortButton({
	children,
	onClick,
	sorted,
}: {
	children: React.ReactNode;
	onClick?: (event: unknown) => void;
	sorted: false | "asc" | "desc";
}) {
	return (
		<Button
			variant="ghost"
			size="sm"
			// Header sort affordance is text-only: drop the ghost hover fill and
			// the size's height/padding so the header cell keeps its metrics.
			className="h-auto gap-1 px-0 text-sm hover:bg-transparent dark:hover:bg-transparent"
			onClick={onClick}
			type="button"
		>
			{children}
			{sorted ? (
				sorted === "asc" ? (
					<ArrowUpIcon className="size-3.5" />
				) : (
					<ArrowDownIcon className="size-3.5" />
				)
			) : null}
		</Button>
	);
}

function UserRowsSkeleton() {
	return skeletonRowIds.map((id) => (
		<TableRow key={id}>
			<TableCell>
				<div className="flex items-center gap-3">
					<Skeleton className="size-8 rounded-full" />
					<div className="flex flex-col gap-1">
						<Skeleton className="h-4 w-32" />
						<Skeleton className="h-3 w-48" />
					</div>
				</div>
			</TableCell>
			<TableCell className="hidden md:table-cell">
				<Skeleton className="h-5 w-16" />
			</TableCell>
			<TableCell>
				<Skeleton className="h-5 w-16" />
			</TableCell>
			<TableCell className="hidden lg:table-cell">
				<Skeleton className="h-4 w-24" />
			</TableCell>
		</TableRow>
	));
}

function UserTableSkeleton() {
	return (
		<div className="overflow-hidden rounded-lg border">
			<Table>
				<TableBody>
					<UserRowsSkeleton />
				</TableBody>
			</Table>
		</div>
	);
}
