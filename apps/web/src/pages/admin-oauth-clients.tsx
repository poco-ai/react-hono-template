import { useQuery } from "@tanstack/react-query";
import type { OauthClientDto } from "@workspace/shared";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@workspace/ui/components/table";
import { KeyRound, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { MutationError } from "@/components/mutation-error";
import { OauthClientFormDialog } from "@/features/oauth-provider/components/oauth-client-form-dialog";
import { OauthClientSecretDialog } from "@/features/oauth-provider/components/oauth-client-secret-dialog";
import {
	adminOauthClientsQuery,
	useCreateOauthClient,
	useDeleteOauthClient,
	useRotateOauthClientSecret,
	useUpdateOauthClient,
} from "@/features/oauth-provider/data";
import { apiErrorMessage } from "@/lib/errors";
import { useDocumentTitle } from "@/lib/use-document-title";

export function AdminOauthClientsPage() {
	const { t } = useTranslation();
	useDocumentTitle(t("oauthProvider.title"));

	const clientsQuery = useQuery(adminOauthClientsQuery());

	const [formOpen, setFormOpen] = useState(false);
	const [editing, setEditing] = useState<OauthClientDto | null>(null);
	const [rotateTarget, setRotateTarget] = useState<OauthClientDto | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<OauthClientDto | null>(null);
	const [revealed, setRevealed] = useState<{
		title: string;
		clientId: string;
		clientSecret: string;
	} | null>(null);

	const createMutation = useCreateOauthClient({
		onSuccess: (created) => {
			setFormOpen(false);
			if (created.clientSecret) {
				setRevealed({
					title: t("oauthProvider.secretDialog.createdTitle"),
					clientId: created.client.clientId,
					clientSecret: created.clientSecret,
				});
			}
		},
	});
	const updateMutation = useUpdateOauthClient({
		onSuccess: () => {
			setFormOpen(false);
			setEditing(null);
		},
	});
	const rotateMutation = useRotateOauthClientSecret({
		onSuccess: (result) => {
			setRotateTarget(null);
			setRevealed({
				title: t("oauthProvider.secretDialog.rotatedTitle"),
				clientId: result.clientId,
				clientSecret: result.clientSecret,
			});
		},
	});
	const deleteMutation = useDeleteOauthClient({
		onSuccess: () => {
			setDeleteTarget(null);
		},
	});

	const items = clientsQuery.data?.items ?? [];
	const listEmpty = !clientsQuery.isPending && items.length === 0;
	const mutating =
		createMutation.isPending ||
		updateMutation.isPending ||
		rotateMutation.isPending ||
		deleteMutation.isPending;

	const openCreate = () => {
		createMutation.reset();
		updateMutation.reset();
		setEditing(null);
		setFormOpen(true);
	};

	const openEdit = (item: OauthClientDto) => {
		createMutation.reset();
		updateMutation.reset();
		setEditing(item);
		setFormOpen(true);
	};

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h1 className="text-2xl font-semibold tracking-tight">
						{t("oauthProvider.title")}
					</h1>
					<p className="text-muted-foreground text-sm">
						{t("oauthProvider.description")}
					</p>
				</div>
				<Button onClick={openCreate}>
					<Plus />
					{t("oauthProvider.newApp")}
				</Button>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>{t("oauthProvider.listTitle")}</CardTitle>
					<CardDescription>
						{t("oauthProvider.listDescription")}
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					{deleteMutation.error && (
						<MutationError error={deleteMutation.error} />
					)}

					<Table>
						{!listEmpty && (
							<TableHeader>
								<TableRow>
									<TableHead>{t("oauthProvider.columns.app")}</TableHead>
									<TableHead>{t("oauthProvider.columns.clientId")}</TableHead>
									<TableHead className="hidden lg:table-cell">
										{t("oauthProvider.columns.redirectUris")}
									</TableHead>
									<TableHead className="hidden md:table-cell">
										{t("oauthProvider.columns.auth")}
									</TableHead>
									<TableHead className="hidden sm:table-cell">
										{t("oauthProvider.columns.status")}
									</TableHead>
									<TableHead className="text-right">
										{t("oauthProvider.columns.actions")}
									</TableHead>
								</TableRow>
							</TableHeader>
						)}
						<TableBody>
							{items.map((item) => {
								const isPublic = item.tokenEndpointAuthMethod === "none";
								return (
									<TableRow key={item.clientId}>
										<TableCell>
											<div className="flex flex-wrap items-center gap-2 font-medium">
												<span>{item.name || t("oauthProvider.unnamed")}</span>
												{item.skipConsent && (
													<Badge variant="secondary">
														{t("oauthProvider.badges.skipConsent")}
													</Badge>
												)}
											</div>
											{item.uri && (
												<div className="text-muted-foreground text-xs">
													{item.uri}
												</div>
											)}
										</TableCell>
										<TableCell>
											<code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs">
												{item.clientId}
											</code>
										</TableCell>
										<TableCell className="hidden max-w-xs lg:table-cell">
											<div className="flex flex-col gap-0.5">
												{item.redirectUris.slice(0, 2).map((uri) => (
													<span
														key={uri}
														className="text-muted-foreground truncate font-mono text-xs"
													>
														{uri}
													</span>
												))}
												{item.redirectUris.length > 2 && (
													<span className="text-muted-foreground text-xs">
														{t("oauthProvider.moreUris", {
															count: item.redirectUris.length - 2,
														})}
													</span>
												)}
											</div>
										</TableCell>
										<TableCell className="hidden md:table-cell">
											<Badge variant="outline" className="font-mono text-xs">
												{isPublic
													? t("oauthProvider.badges.public")
													: item.tokenEndpointAuthMethod}
											</Badge>
										</TableCell>
										<TableCell className="hidden sm:table-cell">
											{item.disabled ? (
												<Badge variant="destructive">
													{t("oauthProvider.badges.disabled")}
												</Badge>
											) : (
												<Badge variant="outline">
													{t("oauthProvider.badges.active")}
												</Badge>
											)}
										</TableCell>
										<TableCell className="text-right">
											<div className="flex justify-end gap-1">
												<Button
													variant="ghost"
													size="icon-sm"
													aria-label={t("common.edit")}
													disabled={mutating}
													onClick={() => openEdit(item)}
												>
													<Pencil />
												</Button>
												<Button
													variant="ghost"
													size="icon-sm"
													aria-label={t("oauthProvider.rotateSecret")}
													disabled={
														mutating || isPublic || !item.hasClientSecret
													}
													onClick={() => setRotateTarget(item)}
												>
													<RefreshCw />
												</Button>
												<Button
													variant="ghost"
													size="icon-sm"
													aria-label={t("common.delete")}
													disabled={mutating}
													onClick={() => setDeleteTarget(item)}
												>
													<Trash2 />
												</Button>
											</div>
										</TableCell>
									</TableRow>
								);
							})}
							{clientsQuery.isPending && (
								<TableRow>
									<TableCell
										colSpan={6}
										className="text-muted-foreground h-16 text-center"
									>
										{t("common.loading")}
									</TableCell>
								</TableRow>
							)}
							{clientsQuery.isError && (
								<TableRow>
									<TableCell
										colSpan={6}
										className="text-center text-destructive"
									>
										{apiErrorMessage(t, clientsQuery.error)}
									</TableCell>
								</TableRow>
							)}
							{listEmpty && (
								<TableRow>
									<TableCell colSpan={6} className="p-0">
										<EmptyState
											icon={KeyRound}
											title={t("oauthProvider.emptyTitle")}
											description={t("oauthProvider.emptyDescription")}
										/>
									</TableCell>
								</TableRow>
							)}
						</TableBody>
					</Table>
				</CardContent>
			</Card>

			<OauthClientFormDialog
				open={formOpen}
				onOpenChange={(open) => {
					setFormOpen(open);
					if (!open) setEditing(null);
				}}
				editing={editing}
				pending={createMutation.isPending || updateMutation.isPending}
				error={editing ? updateMutation.error : createMutation.error}
				onCreate={(input) => createMutation.mutate(input)}
				onUpdate={(clientId, input) =>
					updateMutation.mutate({ clientId, input })
				}
			/>

			<OauthClientSecretDialog
				open={revealed !== null}
				onOpenChange={(open) => !open && setRevealed(null)}
				title={revealed?.title ?? ""}
				clientId={revealed?.clientId ?? ""}
				clientSecret={revealed?.clientSecret ?? ""}
			/>

			<ConfirmDialog
				open={rotateTarget !== null}
				onOpenChange={(open) => !open && setRotateTarget(null)}
				title={t("oauthProvider.rotateTitle")}
				description={t("oauthProvider.rotateDescription", {
					name: rotateTarget?.name || rotateTarget?.clientId || "",
				})}
				confirmLabel={t("oauthProvider.rotateSecret")}
				pending={rotateMutation.isPending}
				error={rotateMutation.error}
				onConfirm={() => {
					if (rotateTarget) rotateMutation.mutate(rotateTarget.clientId);
				}}
			/>

			<ConfirmDialog
				open={deleteTarget !== null}
				onOpenChange={(open) => !open && setDeleteTarget(null)}
				title={t("oauthProvider.deleteTitle")}
				description={t("oauthProvider.deleteDescription", {
					name: deleteTarget?.name || deleteTarget?.clientId || "",
				})}
				confirmLabel={t("common.delete")}
				pending={deleteMutation.isPending}
				error={deleteMutation.error}
				onConfirm={() => {
					if (deleteTarget) deleteMutation.mutate(deleteTarget.clientId);
				}}
			/>
		</div>
	);
}
