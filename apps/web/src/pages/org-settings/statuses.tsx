import type { StatusDto } from "@api/features/statuses/dto/status.dto";
import { useQuery } from "@tanstack/react-query";
import {
	createStatusSchema,
	STATUS_CATEGORIES,
	STATUS_CATEGORY_COLORS,
	STATUS_NAME_MAX_LENGTH,
	type StatusCategory,
} from "@workspace/shared";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { ColorSwatchPicker } from "@workspace/ui/components/color-swatch-picker";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@workspace/ui/components/dialog";
import { Field, FieldError, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from "@workspace/ui/components/item";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Spinner } from "@workspace/ui/components/spinner";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import {
	ArrowDown,
	ArrowUp,
	CircleAlert,
	Pencil,
	Plus,
	Star,
	Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { z } from "zod";
import { EmptyState } from "@/components/empty-state";
import { MutationError } from "@/components/mutation-error";
import { PageHeader } from "@/components/page-header";
import { useOrgFrozen } from "@/features/organizations/use-org-frozen";
import { useOrgRole } from "@/features/organizations/use-org-role";
import {
	statusesQuery,
	useDeleteStatus,
	useReorderStatuses,
	useSaveStatus,
	useSetDefaultStatus,
} from "@/features/statuses/data";
import { apiErrorMessage } from "@/lib/errors";
import { useDocumentTitle } from "@/lib/use-document-title";
import { useZodForm } from "@/lib/use-zod-form";

const DEFAULT_COLOR = STATUS_CATEGORY_COLORS.backlog;

type StatusFormValues = {
	name: string;
	category: StatusCategory;
	color: string;
};

const statusFormSchema = z.preprocess((values) => {
	// Guard non-object input so the wrapper cannot throw a TypeError before zod
	// gets a chance to report validation issues.
	if (!values || typeof values !== "object") {
		return values;
	}
	const input = values as StatusFormValues;
	return {
		name: input.name.trim(),
		category: input.category,
		color: input.color,
	};
}, createStatusSchema);

const INPUT_IDS = { name: "status-name" };

export function StatusesSettingsPage({ orgId }: { orgId: string }) {
	const { t } = useTranslation();
	useDocumentTitle(t("settings.statuses"));

	const statuses = useQuery(statusesQuery(orgId));
	const { canManage } = useOrgRole(orgId);
	const frozen = useOrgFrozen(orgId);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [editing, setEditing] = useState<StatusDto | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<StatusDto | null>(null);

	const saveMutation = useSaveStatus(orgId, editing?.id, {
		onSuccess: () => {
			toast.success(t(editing ? "toast.statusUpdated" : "toast.statusCreated"));
			setDialogOpen(false);
		},
	});

	const reorderMutation = useReorderStatuses(orgId, {
		onSuccess: () => toast.success(t("toast.statusReordered")),
	});

	const defaultMutation = useSetDefaultStatus(orgId, {
		onSuccess: () => toast.success(t("toast.statusUpdated")),
	});

	const deleteMutation = useDeleteStatus(orgId, {
		onSuccess: () => {
			toast.success(t("toast.statusDeleted"));
			setDeleteTarget(null);
		},
	});

	const list = statuses.data ?? [];
	const writable = canManage && !frozen;
	const busy = reorderMutation.isPending || saveMutation.isPending;

	const move = (index: number, direction: -1 | 1) => {
		const target = index + direction;
		if (target < 0 || target >= list.length) {
			return;
		}
		const ids = list.map((status) => status.id);
		const current = ids[index];
		const swapped = ids[target];
		if (!current || !swapped) {
			return;
		}
		ids[index] = swapped;
		ids[target] = current;
		reorderMutation.mutate(ids);
	};

	const makeDefault = (status: StatusDto) => {
		defaultMutation.mutate(status.id);
	};

	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				title={t("settings.statuses")}
				actions={
					canManage && (
						<Button
							onClick={() => {
								saveMutation.reset();
								setEditing(null);
								setDialogOpen(true);
							}}
							disabled={frozen}
						>
							<Plus />
							{t("statuses.create")}
						</Button>
					)
				}
			/>

			{statuses.isPending && (
				<div className="flex flex-col gap-2" aria-busy="true">
					{[0, 1, 2].map((row) => (
						<Skeleton key={row} className="h-14 w-full" />
					))}
				</div>
			)}
			{statuses.isError && (
				<Alert variant="destructive" className="my-8">
					<CircleAlert />
					<AlertDescription className="flex flex-col items-start gap-2">
						<span>{apiErrorMessage(t, statuses.error)}</span>
						<Button
							variant="outline"
							size="sm"
							onClick={() => void statuses.refetch()}
						>
							{t("common.retry")}
						</Button>
					</AlertDescription>
				</Alert>
			)}
			{statuses.data?.length === 0 && (
				<EmptyState title={t("statuses.empty")} />
			)}
			{list.length > 0 && (
				<ItemGroup className="gap-2">
					{list.map((status, index) => (
						<Item key={status.id} variant="outline" size="sm">
							<ItemContent>
								<ItemTitle className="flex items-center gap-2">
									<span
										aria-hidden="true"
										className="size-2.5 shrink-0 rounded-full"
										style={{ backgroundColor: status.color }}
									/>
									<span>{status.name}</span>
									{status.isDefault && (
										<Badge variant="secondary" className="rounded-md">
											{t("statuses.default")}
										</Badge>
									)}
								</ItemTitle>
								<ItemDescription>
									{t(`statuses.categories.${status.category}`, {
										defaultValue: status.category,
									})}
								</ItemDescription>
							</ItemContent>
							<ItemActions>
								{writable && (
									<>
										<Tooltip>
											<TooltipTrigger
												render={
													<Button
														variant="ghost"
														size="icon-sm"
														aria-label={t("statuses.moveUp")}
														disabled={busy || index === 0}
														onClick={() => move(index, -1)}
													>
														<ArrowUp />
													</Button>
												}
											/>
											<TooltipContent>{t("statuses.moveUp")}</TooltipContent>
										</Tooltip>
										<Tooltip>
											<TooltipTrigger
												render={
													<Button
														variant="ghost"
														size="icon-sm"
														aria-label={t("statuses.moveDown")}
														disabled={busy || index === list.length - 1}
														onClick={() => move(index, 1)}
													>
														<ArrowDown />
													</Button>
												}
											/>
											<TooltipContent>{t("statuses.moveDown")}</TooltipContent>
										</Tooltip>
										{!status.isDefault && (
											<Tooltip>
												<TooltipTrigger
													render={
														<Button
															variant="ghost"
															size="icon-sm"
															aria-label={t("statuses.setDefault")}
															disabled={busy}
															onClick={() => makeDefault(status)}
														>
															<Star />
														</Button>
													}
												/>
												<TooltipContent>
													{t("statuses.setDefault")}
												</TooltipContent>
											</Tooltip>
										)}
										<Tooltip>
											<TooltipTrigger
												render={
													<Button
														variant="ghost"
														size="icon-sm"
														aria-label={t("statuses.edit")}
														disabled={busy}
														onClick={() => {
															saveMutation.reset();
															setEditing(status);
															setDialogOpen(true);
														}}
													>
														<Pencil />
													</Button>
												}
											/>
											<TooltipContent>{t("statuses.edit")}</TooltipContent>
										</Tooltip>
										<Tooltip>
											<TooltipTrigger
												render={
													<Button
														variant="ghost"
														size="icon-sm"
														className="text-destructive hover:text-destructive"
														aria-label={t("common.delete")}
														disabled={busy || list.length <= 1}
														onClick={() => {
															deleteMutation.reset();
															setDeleteTarget(status);
														}}
													>
														<Trash2 />
													</Button>
												}
											/>
											<TooltipContent>
												{list.length <= 1
													? t("statuses.lastStatusHint")
													: t("common.delete")}
											</TooltipContent>
										</Tooltip>
									</>
								)}
							</ItemActions>
						</Item>
					))}
				</ItemGroup>
			)}

			{reorderMutation.isError && (
				<MutationError error={reorderMutation.error} />
			)}
			{defaultMutation.isError && (
				<MutationError error={defaultMutation.error} />
			)}

			<StatusDialog
				open={dialogOpen}
				onOpenChange={(open) => {
					setDialogOpen(open);
					if (!open) {
						saveMutation.reset();
					}
				}}
				status={editing}
				pending={saveMutation.isPending}
				error={saveMutation.error}
				onSubmit={(input) => saveMutation.mutate(input)}
			/>

			<DeleteStatusDialog
				key={deleteTarget?.id ?? "none"}
				status={deleteTarget}
				statuses={list}
				pending={deleteMutation.isPending}
				error={deleteMutation.error}
				onOpenChange={(open) => {
					if (!open) {
						setDeleteTarget(null);
						deleteMutation.reset();
					}
				}}
				onConfirm={(migrateToStatusId) => {
					if (deleteTarget) {
						deleteMutation.mutate({
							statusId: deleteTarget.id,
							migrateToStatusId,
						});
					}
				}}
			/>
		</div>
	);
}

function StatusDialog({
	open,
	onOpenChange,
	status,
	pending,
	error,
	onSubmit,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	status: StatusDto | null;
	pending: boolean;
	error: Error | null;
	onSubmit: (input: {
		name: string;
		category: StatusCategory;
		color: string;
	}) => void;
}) {
	const { t } = useTranslation();
	const { form, fieldErrors, handleSubmit, reset } =
		useZodForm<StatusFormValues>({
			defaultValues: {
				name: "",
				category: "backlog",
				color: DEFAULT_COLOR,
			},
			schema: statusFormSchema,
			onSubmit,
			t,
			inputIds: INPUT_IDS,
		});

	useEffect(() => {
		if (open) {
			reset({
				name: status?.name ?? "",
				category: (status?.category as StatusCategory) ?? "backlog",
				color: status?.color ?? DEFAULT_COLOR,
			});
		}
	}, [open, status, reset]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-sm" closeLabel={t("common.close")}>
				<DialogHeader>
					<DialogTitle>
						{status ? t("statuses.editTitle") : t("statuses.createTitle")}
					</DialogTitle>
					<DialogDescription>
						{status
							? t("statuses.editDescription")
							: t("statuses.createDescription")}
					</DialogDescription>
				</DialogHeader>
				<form
					noValidate
					className="flex flex-col gap-4"
					onSubmit={handleSubmit}
				>
					<form.Field name="name">
						{(field) => (
							<Field data-invalid={fieldErrors.name ? true : undefined}>
								<FieldLabel htmlFor="status-name">
									{t("statuses.name")}
								</FieldLabel>
								<Input
									id="status-name"
									value={field.state.value}
									placeholder={t("statuses.namePlaceholder")}
									onChange={(event) => field.handleChange(event.target.value)}
									maxLength={STATUS_NAME_MAX_LENGTH}
									aria-invalid={fieldErrors.name ? true : undefined}
									aria-describedby={
										fieldErrors.name ? "status-name-error" : undefined
									}
								/>
								<FieldError id="status-name-error">
									{fieldErrors.name}
								</FieldError>
							</Field>
						)}
					</form.Field>
					<form.Field name="category">
						{(field) => (
							<Field>
								<FieldLabel htmlFor="status-category">
									{t("statuses.category")}
								</FieldLabel>
								<Select
									value={field.state.value}
									onValueChange={(value) => {
										if (value) {
											const next = value as StatusCategory;
											field.handleChange(next);
											if (!status) {
												form.setFieldValue(
													"color",
													STATUS_CATEGORY_COLORS[next],
												);
											}
										}
									}}
								>
									<SelectTrigger id="status-category" className="w-full">
										<SelectValue>
											{t(`statuses.categories.${field.state.value}`)}
										</SelectValue>
									</SelectTrigger>
									<SelectContent>
										{STATUS_CATEGORIES.map((value) => (
											<SelectItem key={value} value={value}>
												{t(`statuses.categories.${value}`)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
						)}
					</form.Field>
					<form.Field name="color">
						{(field) => (
							<Field>
								<FieldLabel>{t("statuses.color")}</FieldLabel>
								<ColorSwatchPicker
									value={field.state.value}
									onChange={field.handleChange}
									ariaLabel={t("statuses.color")}
								/>
							</Field>
						)}
					</form.Field>
					{error && <MutationError error={error} />}
					<DialogFooter>
						<Button type="submit" disabled={pending}>
							{pending && <Spinner />}
							{status ? t("common.save") : t("common.create")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function DeleteStatusDialog({
	status,
	statuses,
	pending,
	error,
	onOpenChange,
	onConfirm,
}: {
	status: StatusDto | null;
	statuses: StatusDto[];
	pending: boolean;
	error: Error | null;
	onOpenChange: (open: boolean) => void;
	onConfirm: (migrateToStatusId: string) => void;
}) {
	const { t } = useTranslation();
	const targets = statuses.filter((entry) => entry.id !== status?.id);
	// The parent remounts this dialog per target (`key`), so the first render
	// already has the right default migration target.
	const [migrateTo, setMigrateTo] = useState(() => targets[0]?.id ?? "");

	return (
		<AlertDialog open={status !== null} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{t("statuses.deleteTitle", { name: status?.name ?? "" })}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{t("statuses.deleteDescription")}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<Field>
					<FieldLabel htmlFor="status-migrate-to">
						{t("statuses.migrateTo")}
					</FieldLabel>
					<Select
						value={migrateTo || null}
						onValueChange={(value) => value && setMigrateTo(value)}
					>
						<SelectTrigger id="status-migrate-to" className="w-full">
							<SelectValue placeholder={t("statuses.migratePlaceholder")}>
								{targets.find((target) => target.id === migrateTo)?.name}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{targets.map((target) => (
								<SelectItem key={target.id} value={target.id}>
									{target.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
				{error && <MutationError error={error} />}
				<AlertDialogFooter>
					<AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
					<Button
						variant="destructive"
						disabled={pending || !migrateTo}
						onClick={() => onConfirm(migrateTo)}
					>
						{pending && <Spinner />}
						{t("common.delete")}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
