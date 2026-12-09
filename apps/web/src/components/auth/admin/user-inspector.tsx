"use client";

import {
	fieldsWithModelValues,
	getAdditionalFieldDefaultValues,
	getAdditionalFieldSubmitValues,
} from "@better-auth-ui/core";
import {
	type AdminAuthClient,
	isAdminTarget,
} from "@better-auth-ui/core/plugins/admin";
import {
	useAuth,
	useAuthPlugin,
	useCopyToClipboard,
	useSession,
} from "@better-auth-ui/react";
import {
	useAdminUser,
	useAdminUserSessions,
} from "@better-auth-ui/react/plugins/admin";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@workspace/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import {
	Field,
	FieldContent,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@workspace/ui/components/field";
import {
	InputGroup,
	InputGroupInput,
} from "@workspace/ui/components/input-group";
import {
	RadioGroup,
	RadioGroupItem,
} from "@workspace/ui/components/radio-group";
import { Separator } from "@workspace/ui/components/separator";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Switch } from "@workspace/ui/components/switch";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@workspace/ui/components/tabs";
import {
	BanIcon,
	CheckIcon,
	CopyIcon,
	EllipsisIcon,
	KeyRoundIcon,
	LogInIcon,
	Monitor,
	ShieldAlertIcon,
	Trash2Icon,
	UserRound,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { UserAvatar } from "@/components/auth/user/user-avatar";
import {
	useAuthBanAdminUser,
	useAuthUnbanAdminUser,
	useImpersonateAdminUser,
	useRemoveAdminUser,
	useRevokeAdminUserSession,
	useRevokeAdminUserSessions,
	useSetAdminUserRole,
	useUpdateAdminUser,
} from "@/features/admin/data";
import { adminPlugin } from "@/lib/auth/admin-plugin";
import { getAuthAdditionalFieldValidators, useAuthForm } from "../auth-form";
import { PasswordDialog } from "./admin-password-dialog";
import { AdminState, skeletonRowIds } from "./admin-state";
import {
	asAdminRoles,
	formatDate,
	getAdminErrorMessage,
	useAdminPermission,
} from "./admin-user-policy";

type DangerousAction = "ban" | "delete" | "impersonate" | "revokeAll";

const parseAdminRoles = (
	role: string | undefined,
	fallback: string,
	allowMultipleRoles: boolean,
) => {
	const roles = role
		?.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	const resolved = roles?.length ? roles : [fallback];
	return allowMultipleRoles ? resolved : resolved.slice(0, 1);
};

const getBanDurationSeconds = (value: string) => {
	if (!value) return undefined;
	const days = Number(value);
	if (!Number.isSafeInteger(days) || days <= 0) return null;
	const seconds = days * 86_400;
	return Number.isSafeInteger(seconds) ? seconds : null;
};

export function UserInspector({
	canGetUser,
	open,
	onOpenChange,
	userId,
}: {
	canGetUser: boolean;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	userId?: string;
}) {
	const auth = useAuth<AdminAuthClient>();
	const config = useAuthPlugin(adminPlugin);
	const contributedTabs = auth.plugins.flatMap((plugin) =>
		(plugin.adminUserTabs ?? []).map((tab) => ({
			...tab,
			value: `${plugin.id}:${tab.id}`,
		})),
	);
	const detail = useAdminUser(auth.authClient, userId, {
		enabled: canGetUser,
	});
	const user = detail.data;
	const sessionsPermission = useAdminPermission(
		auth.authClient,
		{
			session: ["list"],
		},
		{ enabled: Boolean(userId) },
	);
	const sessions = useAdminUserSessions(auth.authClient, userId, {
		enabled: sessionsPermission.data?.success === true,
	});
	const { data: actor } = useSession(auth.authClient);
	const canSetRole = useAdminPermission(
		auth.authClient,
		{
			user: ["set-role"],
		},
		{ enabled: Boolean(userId) },
	);
	const canUpdate = useAdminPermission(
		auth.authClient,
		{ user: ["update"] },
		{ enabled: Boolean(userId) },
	);
	const canSetEmail = useAdminPermission(
		auth.authClient,
		{ user: ["set-email"] },
		{ enabled: Boolean(userId) },
	);
	const canSetPassword = useAdminPermission(
		auth.authClient,
		{
			user: ["set-password"],
		},
		{ enabled: Boolean(userId) },
	);
	const canBan = useAdminPermission(
		auth.authClient,
		{ user: ["ban"] },
		{ enabled: Boolean(userId) },
	);
	const canImpersonate = useAdminPermission(
		auth.authClient,
		{
			user: ["impersonate"],
		},
		{ enabled: Boolean(userId) },
	);
	const targetIsAdmin = user
		? isAdminTarget(user, config.adminRoles, config.adminUserIds)
		: false;
	const canImpersonateAdmins = useAdminPermission(
		auth.authClient,
		{ user: ["impersonate-admins"] },
		{ enabled: Boolean(userId && targetIsAdmin) },
	);
	const canDelete = useAdminPermission(
		auth.authClient,
		{ user: ["delete"] },
		{ enabled: Boolean(userId) },
	);
	const canRevoke = useAdminPermission(
		auth.authClient,
		{
			session: ["revoke"],
		},
		{ enabled: Boolean(userId) },
	);
	const {
		copied: userIdCopied,
		copy: copyUserId,
		reset: resetUserIdCopy,
	} = useCopyToClipboard();

	useEffect(() => {
		if (open && userId) resetUserIdCopy();
	}, [open, userId, resetUserIdCopy]);

	const [banReason, setBanReason] = useState("");
	const [banDuration, setBanDuration] = useState("");
	const banDurationSeconds = getBanDurationSeconds(banDuration);
	const [passwordOpen, setPasswordOpen] = useState(false);
	const [dangerousAction, setDangerousAction] = useState<DangerousAction>();
	const isSelf = user?.id === actor?.user.id;

	const updateUser = useUpdateAdminUser(auth.authClient, actor?.user.id);

	useEffect(() => {
		if (user?.id) updateUser.reset();
	}, [user?.id, updateUser.reset]);

	useEffect(() => {
		if (!open) updateUser.reset();
	}, [open, updateUser.reset]);

	const setRoleMutation = useSetAdminUserRole(auth.authClient, actor?.user.id);
	const ban = useAuthBanAdminUser(auth.authClient, actor?.user.id);
	const unban = useAuthUnbanAdminUser(auth.authClient, actor?.user.id);
	const remove = useRemoveAdminUser(auth.authClient, actor?.user.id);
	const impersonate = useImpersonateAdminUser(auth.authClient, actor?.user.id);
	const revokeSession = useRevokeAdminUserSession(
		auth.authClient,
		actor?.user.id,
		userId,
	);
	const revokeSessions = useRevokeAdminUserSessions(
		auth.authClient,
		actor?.user.id,
		userId,
	);
	const configuredUserFields = useMemo(
		() =>
			fieldsWithModelValues(
				auth.additionalFields ?? [],
				user ? (user as unknown as Record<string, unknown>) : {},
			),
		[auth.additionalFields, user],
	);
	const profileForm = useAuthForm({
		defaultValues: {
			additionalFields: getAdditionalFieldDefaultValues(configuredUserFields),
			email: "",
			emailVerified: false,
			name: "",
			roles: [config.defaultRole],
		},
		onSubmit: async ({ value }) => {
			if (!user) return;

			const mutations: Promise<unknown>[] = [];
			if (canUpdate.data?.success) {
				mutations.push(
					updateUser.mutateAsync({
						userId: user.id,
						data: {
							...getAdditionalFieldSubmitValues(
								configuredUserFields,
								value.additionalFields,
							),
							name: value.name.trim(),
							...(canSetEmail.data?.success
								? {
										email: value.email.trim(),
										emailVerified: value.emailVerified,
									}
								: {}),
						},
					}),
				);
			}
			if (canSetRole.data?.success && !isSelf) {
				mutations.push(
					setRoleMutation.mutateAsync({
						userId: user.id,
						role: asAdminRoles(value.roles),
					}),
				);
			}

			try {
				await Promise.all(mutations);
				onOpenChange(false);
			} catch {
				// Mutation errors are rendered next to the form.
			}
		},
	});

	useEffect(() => {
		profileForm.reset({
			additionalFields: getAdditionalFieldDefaultValues(configuredUserFields),
			email: user?.email ?? "",
			emailVerified: user?.emailVerified ?? false,
			name: user?.name ?? "",
			roles: parseAdminRoles(
				user?.role,
				config.defaultRole,
				config.allowMultipleRoles,
			),
		});
	}, [
		config.allowMultipleRoles,
		config.defaultRole,
		configuredUserFields,
		profileForm.reset,
		user?.email,
		user?.emailVerified,
		user?.name,
		user?.role,
	]);

	const confirm = () => {
		if (!user) return;
		if (dangerousAction === "ban") {
			if (banDurationSeconds === null) return;
			ban.mutate(
				{
					banExpiresIn: banDurationSeconds,
					banReason: banReason.trim() || undefined,
					userId: user.id,
				},
				{
					onSuccess: () => {
						setBanDuration("");
						setBanReason("");
						setDangerousAction(undefined);
					},
				},
			);
		}
		if (dangerousAction === "delete")
			remove.mutate(
				{ userId: user.id },
				{
					onSuccess: () => {
						setDangerousAction(undefined);
						onOpenChange(false);
					},
				},
			);
		if (dangerousAction === "revokeAll")
			revokeSessions.mutate(
				{ userId: user.id },
				{ onSuccess: () => setDangerousAction(undefined) },
			);
		if (dangerousAction === "impersonate")
			impersonate.mutate(
				{ userId: user.id },
				{
					onSuccess: () => {
						setDangerousAction(undefined);
						if (config.impersonationRedirectTo)
							auth.navigate({ to: config.impersonationRedirectTo });
					},
				},
			);
	};
	const closeDangerousAction = () => {
		ban.reset();
		remove.reset();
		revokeSessions.reset();
		impersonate.reset();
		setBanDuration("");
		setBanReason("");
		setDangerousAction(undefined);
	};
	const dangerousMutation =
		dangerousAction === "ban"
			? ban
			: dangerousAction === "delete"
				? remove
				: dangerousAction === "revokeAll"
					? revokeSessions
					: impersonate;
	const dangerousError = getAdminErrorMessage(dangerousMutation.error);
	const dangerLabel =
		dangerousAction === "ban"
			? config.localization.banUser
			: dangerousAction === "delete"
				? config.localization.deleteUser
				: dangerousAction === "revokeAll"
					? config.localization.revokeAllSessions
					: config.localization.impersonateUser;

	return (
		<>
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent className="h-[min(52rem,calc(100vh-2rem))] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-4xl">
					<DialogHeader className="border-b px-6 py-5 pr-14">
						{user ? (
							<div className="flex items-center justify-between gap-4">
								<div className="flex min-w-0 items-center gap-3">
									<UserAvatar className="size-12" user={user} />
									<div className="min-w-0">
										<DialogTitle className="truncate">{user.name}</DialogTitle>
										<DialogDescription className="truncate">
											{user.email}
										</DialogDescription>
									</div>
								</div>
								<div className="flex shrink-0 items-center gap-2">
									<Badge variant={user.banned ? "destructive" : "secondary"}>
										{user.banned
											? config.localization.banned
											: config.localization.active}
									</Badge>
									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<Button
													aria-label={config.localization.moreActions}
													size="icon-sm"
													variant="ghost"
												>
													<EllipsisIcon />
												</Button>
											}
										/>
										<DropdownMenuContent align="end" className="w-48">
											<DropdownMenuGroup>
												<DropdownMenuItem
													disabled={
														canImpersonate.isPending ||
														!canImpersonate.data?.success ||
														(targetIsAdmin &&
															(canImpersonateAdmins.isPending ||
																!canImpersonateAdmins.data?.success)) ||
														isSelf
													}
													onSelect={() => setDangerousAction("impersonate")}
												>
													<LogInIcon />
													{config.localization.impersonateUser}
												</DropdownMenuItem>
											</DropdownMenuGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								</div>
							</div>
						) : (
							<>
								<DialogTitle>{config.localization.userDetails}</DialogTitle>
								<DialogDescription>
									{config.localization.usersDescription}
								</DialogDescription>
							</>
						)}
					</DialogHeader>
					{detail.isPending ? (
						<div className="flex flex-col gap-3 p-6">
							<Skeleton className="size-14 rounded-full" />
							<Skeleton className="h-5 w-40" />
							<Skeleton className="h-4 w-64" />
						</div>
					) : user ? (
						<Tabs
							className="min-h-0 gap-0 overflow-hidden"
							defaultValue="overview"
						>
							<TabsList className="mx-6 h-11 shrink-0" variant="line">
								<TabsTrigger value="overview">
									<UserRound
										aria-hidden="true"
										className="text-muted-foreground"
									/>
									{config.localization.overview}
								</TabsTrigger>
								<TabsTrigger
									disabled={
										sessionsPermission.isPending ||
										!sessionsPermission.data?.success
									}
									value="sessions"
								>
									<Monitor
										aria-hidden="true"
										className="text-muted-foreground"
									/>
									{config.localization.sessions}
								</TabsTrigger>
								{contributedTabs.map((tab) => (
									<TabsTrigger key={tab.value} value={tab.value}>
										{tab.label}
									</TabsTrigger>
								))}
							</TabsList>
							<TabsContent className="min-h-0 overflow-hidden" value="overview">
								<profileForm.AppForm>
									<profileForm.AuthFormRoot className="grid h-full grid-rows-[minmax(0,1fr)_auto]">
										<div className="overflow-y-auto">
											<section className="flex flex-col gap-5 p-6">
												<h3 className="font-medium">
													{config.localization.profileAndAccess}
												</h3>
												<FieldGroup className="grid gap-5 md:grid-cols-2">
													<profileForm.Field name="name">
														{(field) => (
															<Field>
																<FieldLabel htmlFor="admin-user-name">
																	{config.localization.name}
																</FieldLabel>
																<InputGroup>
																	<InputGroupInput
																		disabled={!canUpdate.data?.success}
																		id="admin-user-name"
																		name={field.name}
																		value={field.state.value}
																		onChange={(event) =>
																			field.handleChange(event.target.value)
																		}
																	/>
																</InputGroup>
															</Field>
														)}
													</profileForm.Field>
													<profileForm.Field name="email">
														{(field) => (
															<Field>
																<FieldLabel htmlFor="admin-user-email">
																	{config.localization.email}
																</FieldLabel>
																<InputGroup>
																	<InputGroupInput
																		disabled={
																			!canUpdate.data?.success ||
																			!canSetEmail.data?.success
																		}
																		id="admin-user-email"
																		name={field.name}
																		onChange={(event) =>
																			field.handleChange(event.target.value)
																		}
																		required
																		type="email"
																		value={field.state.value}
																	/>
																</InputGroup>
															</Field>
														)}
													</profileForm.Field>
													<profileForm.Field name="emailVerified">
														{(field) => (
															<Field orientation="horizontal">
																<Switch
																	checked={field.state.value}
																	disabled={
																		!canUpdate.data?.success ||
																		!canSetEmail.data?.success
																	}
																	id="admin-user-email-verified"
																	onCheckedChange={field.handleChange}
																/>
																<FieldContent>
																	<FieldLabel htmlFor="admin-user-email-verified">
																		{config.localization.emailVerified}
																	</FieldLabel>
																</FieldContent>
															</Field>
														)}
													</profileForm.Field>
													<FieldSet>
														<FieldLegend variant="label">
															{config.localization.role}
														</FieldLegend>
														<profileForm.Field name="roles">
															{(field) =>
																config.allowMultipleRoles ? (
																	<FieldGroup
																		className="flex-row flex-wrap gap-4"
																		data-slot="checkbox-group"
																	>
																		{config.roles.map((item) => (
																			<Field
																				key={item}
																				orientation="horizontal"
																			>
																				<Checkbox
																					checked={field.state.value.includes(
																						item,
																					)}
																					disabled={
																						isSelf || !canSetRole.data?.success
																					}
																					id={`admin-user-role-${item}`}
																					onCheckedChange={(checked) => {
																						const next = checked
																							? [...field.state.value, item]
																							: field.state.value.filter(
																									(role) => role !== item,
																								);
																						if (next.length)
																							field.handleChange(next);
																					}}
																				/>
																				<FieldLabel
																					htmlFor={`admin-user-role-${item}`}
																				>
																					{item}
																				</FieldLabel>
																			</Field>
																		))}
																	</FieldGroup>
																) : (
																	<RadioGroup
																		className="flex-row flex-wrap gap-4"
																		disabled={
																			isSelf || !canSetRole.data?.success
																		}
																		onValueChange={(role) =>
																			field.handleChange([role])
																		}
																		value={field.state.value[0] ?? ""}
																	>
																		{config.roles.map((item) => (
																			<Field
																				key={item}
																				orientation="horizontal"
																			>
																				<RadioGroupItem
																					id={`admin-user-role-${item}`}
																					value={item}
																				/>
																				<FieldLabel
																					htmlFor={`admin-user-role-${item}`}
																				>
																					{item}
																				</FieldLabel>
																			</Field>
																		))}
																	</RadioGroup>
																)
															}
														</profileForm.Field>
													</FieldSet>
													{configuredUserFields.map((configuredField) => (
														<profileForm.AppField
															key={configuredField.name}
															name={`additionalFields.${configuredField.name}`}
															validators={getAuthAdditionalFieldValidators(
																configuredField,
																auth.localization.auth.fieldRequired,
															)}
														>
															{(field) => (
																<field.AuthFormAdditionalField
																	field={configuredField}
																	isPending={
																		updateUser.isPending ||
																		!canUpdate.data?.success
																	}
																/>
															)}
														</profileForm.AppField>
													))}
												</FieldGroup>
												<FieldError>
													{getAdminErrorMessage(updateUser.error) ??
														getAdminErrorMessage(setRoleMutation.error)}
												</FieldError>
											</section>
											<Separator />
											<section className="flex flex-col gap-4 p-6">
												<h3 className="font-medium">
													{config.localization.accountInformation}
												</h3>
												<dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2">
													<div className="flex flex-col gap-1">
														<dt className="text-muted-foreground">
															{config.localization.userId}
														</dt>
														<dd className="flex min-w-0 items-center gap-1">
															<code className="truncate text-xs">
																{user.id}
															</code>
															<Button
																aria-label={
																	userIdCopied
																		? auth.localization.settings
																				.copiedToClipboard
																		: config.localization.copyUserId
																}
																onClick={() => copyUserId(user.id)}
																size="icon-xs"
																type="button"
																variant="ghost"
															>
																{userIdCopied ? <CheckIcon /> : <CopyIcon />}
															</Button>
														</dd>
													</div>
													<div className="flex flex-col gap-1">
														<dt className="text-muted-foreground">
															{config.localization.created}
														</dt>
														<dd>{formatDate(user.createdAt)}</dd>
													</div>
													<div className="flex flex-col gap-1">
														<dt className="text-muted-foreground">
															{config.localization.status}
														</dt>
														<dd>
															<Badge
																variant={
																	user.banned ? "destructive" : "secondary"
																}
															>
																{user.banned
																	? config.localization.banned
																	: config.localization.active}
															</Badge>
														</dd>
													</div>
													{user.banned && user.banReason ? (
														<div className="flex flex-col gap-1">
															<dt className="text-muted-foreground">
																{config.localization.banReason}
															</dt>
															<dd>{user.banReason}</dd>
														</div>
													) : null}
													{user.banned && user.banExpires ? (
														<div className="flex flex-col gap-1">
															<dt className="text-muted-foreground">
																{config.localization.banExpires}
															</dt>
															<dd>{formatDate(user.banExpires)}</dd>
														</div>
													) : null}
												</dl>
											</section>
											<Separator />
											<section className="flex flex-col gap-4 p-6">
												<h3 className="font-medium">
													{config.localization.security}
												</h3>
												<div>
													<Button
														disabled={
															canSetPassword.isPending ||
															!canSetPassword.data?.success
														}
														onClick={() => setPasswordOpen(true)}
														type="button"
														variant="outline"
													>
														<KeyRoundIcon />
														{config.localization.setPassword}
													</Button>
												</div>
											</section>
											<Separator />
											<section className="flex flex-col gap-4 p-6">
												<h3 className="font-medium">
													{config.localization.dangerZone}
												</h3>
												<div className="flex flex-wrap gap-2">
													<Button
														disabled={
															canBan.isPending ||
															!canBan.data?.success ||
															isSelf ||
															(!user.banned && targetIsAdmin)
														}
														onClick={() =>
															user.banned
																? unban.mutate({ userId: user.id })
																: setDangerousAction("ban")
														}
														type="button"
														variant="outline"
													>
														<BanIcon />
														{user.banned
															? config.localization.unbanUser
															: config.localization.banUser}
													</Button>
													<Button
														disabled={
															canDelete.isPending ||
															!canDelete.data?.success ||
															isSelf
														}
														onClick={() => setDangerousAction("delete")}
														type="button"
														variant="destructive"
													>
														<Trash2Icon />
														{config.localization.deleteUser}
													</Button>
												</div>
												{unban.error ? (
													<FieldError>
														{getAdminErrorMessage(unban.error)}
													</FieldError>
												) : null}
											</section>
										</div>
										<div className="flex flex-col-reverse gap-2 border-t bg-muted/50 px-6 py-4 sm:flex-row sm:justify-end">
											<Button
												onClick={() => onOpenChange(false)}
												type="button"
												variant="outline"
											>
												{config.localization.cancel}
											</Button>
											<profileForm.Subscribe
												selector={(state) => [
													state.values.name,
													state.values.email,
												]}
											>
												{([name, email]) => (
													<profileForm.AuthFormSubmitButton
														disabled={
															!name.trim() ||
															!email.trim() ||
															updateUser.isPending ||
															setRoleMutation.isPending ||
															canUpdate.isPending ||
															canSetRole.isPending ||
															(!canUpdate.data?.success &&
																(!canSetRole.data?.success || isSelf))
														}
													>
														{config.localization.saveChanges}
													</profileForm.AuthFormSubmitButton>
												)}
											</profileForm.Subscribe>
										</div>
									</profileForm.AuthFormRoot>
								</profileForm.AppForm>
							</TabsContent>
							<TabsContent
								className="min-h-0 overflow-y-auto p-6"
								value="sessions"
							>
								<div className="flex flex-col gap-3">
									{sessionsPermission.isPending || sessions.isPending ? (
										skeletonRowIds
											.slice(0, 3)
											.map((id) => (
												<Skeleton
													className="h-20 w-full"
													key={`session-${id}`}
												/>
											))
									) : !sessionsPermission.data?.success ? (
										<p className="text-sm text-muted-foreground">
											{config.localization.accessDeniedDescription}
										</p>
									) : sessions.data?.sessions.length ? (
										<>
											<Button
												className="self-end"
												disabled={
													canRevoke.isPending ||
													!canRevoke.data?.success ||
													isSelf
												}
												onClick={() => setDangerousAction("revokeAll")}
												variant="outline"
											>
												{config.localization.revokeAllSessions}
											</Button>
											{sessions.data.sessions.map((item) => (
												<div
													className="flex items-start justify-between gap-3 rounded-lg border p-3"
													key={item.id}
												>
													<div className="min-w-0 text-sm">
														<div className="truncate font-medium">
															{item.userAgent || config.localization.sessions}
														</div>
														<div className="text-xs text-muted-foreground">
															{formatDate(item.createdAt)} ·{" "}
															{formatDate(item.expiresAt)}
														</div>
														{config.showIpAddress && item.ipAddress ? (
															<div className="mt-1 font-mono text-xs text-muted-foreground">
																{item.ipAddress}
															</div>
														) : null}
													</div>
													<Button
														aria-label={config.localization.revoke}
														disabled={
															revokeSession.isPending ||
															canRevoke.isPending ||
															!canRevoke.data?.success ||
															isSelf
														}
														onClick={() =>
															revokeSession.mutate({ sessionToken: item.token })
														}
														size="icon-sm"
														variant="ghost"
													>
														<Trash2Icon />
													</Button>
												</div>
											))}
										</>
									) : (
										<p className="py-8 text-center text-sm text-muted-foreground">
											{config.localization.noSessions}
										</p>
									)}
								</div>
							</TabsContent>
							{contributedTabs.map((tab) => {
								const ContributedTab = tab.component;
								return (
									<TabsContent
										className="min-h-0 overflow-y-auto p-6"
										key={tab.value}
										value={tab.value}
									>
										<ContributedTab userId={user.id} />
									</TabsContent>
								);
							})}
						</Tabs>
					) : (
						<AdminState
							icon={<ShieldAlertIcon />}
							title={config.localization.loadUsersError}
							description={config.localization.loadUsersErrorDescription}
						/>
					)}
				</DialogContent>
			</Dialog>
			<PasswordDialog
				open={passwordOpen}
				onOpenChange={setPasswordOpen}
				userId={user?.id}
			/>
			<AlertDialog
				open={Boolean(dangerousAction)}
				onOpenChange={(value) => !value && closeDangerousAction()}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{dangerLabel}</AlertDialogTitle>
						<AlertDialogDescription>{user?.email}</AlertDialogDescription>
					</AlertDialogHeader>
					{dangerousAction === "ban" ? (
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="admin-ban-reason">
									{config.localization.banReason}
								</FieldLabel>
								<InputGroup>
									<InputGroupInput
										id="admin-ban-reason"
										onChange={(event) => setBanReason(event.target.value)}
										value={banReason}
									/>
								</InputGroup>
							</Field>
							<Field>
								<FieldLabel htmlFor="admin-ban-duration">
									{config.localization.banDuration}
								</FieldLabel>
								<InputGroup>
									<InputGroupInput
										id="admin-ban-duration"
										min="1"
										onChange={(event) => setBanDuration(event.target.value)}
										step="1"
										type="number"
										value={banDuration}
									/>
								</InputGroup>
								<p className="text-xs text-muted-foreground">
									{config.localization.banDurationDescription}
								</p>
							</Field>
						</FieldGroup>
					) : null}
					{dangerousError ? <FieldError>{dangerousError}</FieldError> : null}
					<AlertDialogFooter>
						<AlertDialogCancel>{config.localization.cancel}</AlertDialogCancel>
						<AlertDialogAction
							disabled={
								isSelf ||
								dangerousMutation.isPending ||
								(dangerousAction === "ban" && banDurationSeconds === null)
							}
							onClick={(event) => {
								event.preventDefault();
								confirm();
							}}
							variant={dangerousAction === "delete" ? "destructive" : "default"}
						>
							{dangerLabel}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
