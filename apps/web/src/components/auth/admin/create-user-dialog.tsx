"use client";

import {
	getAdditionalFieldDefaultValues,
	getAdditionalFieldSubmitValues,
} from "@better-auth-ui/core";
import type { AdminAuthClient } from "@better-auth-ui/core/plugins/admin";
import { useAuth, useAuthPlugin, useSession } from "@better-auth-ui/react";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@workspace/ui/components/dialog";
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
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Switch } from "@workspace/ui/components/switch";
import { useEffect } from "react";
import { useCreateAdminUser } from "@/features/admin/data";
import { adminPlugin } from "@/lib/auth/admin-plugin";
import { getAuthAdditionalFieldValidators, useAuthForm } from "../auth-form";
import {
	asAdminRoles,
	getAdminErrorMessage,
	useAdminPermission,
} from "./admin-user-policy";

export function CreateUserDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const auth = useAuth<AdminAuthClient>();
	const config = useAuthPlugin(adminPlugin);
	const { data: session } = useSession(auth.authClient);
	const createUser = useCreateAdminUser(auth.authClient, session?.user.id);
	const canSetRole = useAdminPermission(auth.authClient, {
		user: ["set-role"],
	});
	const additionalFields = auth.additionalFields ?? [];
	const form = useAuthForm({
		defaultValues: {
			additionalFields: getAdditionalFieldDefaultValues(additionalFields),
			email: "",
			emailVerified: false,
			name: "",
			password: "",
			roles: [config.defaultRole],
		},
		onSubmit: async ({ value }) => {
			try {
				await createUser.mutateAsync(
					{
						data: {
							...getAdditionalFieldSubmitValues(
								additionalFields,
								value.additionalFields,
							),
							emailVerified: value.emailVerified,
						},
						email: value.email,
						name: value.name,
						password: value.password,
						...(canSetRole.data?.success
							? { role: asAdminRoles(value.roles) }
							: {}),
					},
					{ onSuccess: close },
				);
			} catch {
				// The mutation reports the error through its configured handler.
			}
		},
	});

	useEffect(() => {
		if (!config.allowMultipleRoles)
			form.setFieldValue("roles", (current) => current.slice(0, 1));
	}, [config.allowMultipleRoles, form.setFieldValue]);

	const close = () => {
		form.reset();
		createUser.reset();
		onOpenChange(false);
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(value) => (value ? onOpenChange(true) : close())}
		>
			<DialogContent>
				<form.AppForm>
					<form.AuthFormRoot className="flex flex-col gap-4">
						<DialogHeader>
							<DialogTitle>{config.localization.createUser}</DialogTitle>
							<DialogDescription>
								{config.localization.usersDescription}
							</DialogDescription>
						</DialogHeader>
						<FieldGroup>
							<form.Field name="name">
								{(field) => (
									<Field>
										<FieldLabel htmlFor="admin-create-name">
											{config.localization.name}
										</FieldLabel>
										<InputGroup>
											<InputGroupInput
												id="admin-create-name"
												name={field.name}
												onChange={(event) =>
													field.handleChange(event.target.value)
												}
												required
												value={field.state.value}
											/>
										</InputGroup>
									</Field>
								)}
							</form.Field>
							<form.Field name="email">
								{(field) => (
									<Field>
										<FieldLabel htmlFor="admin-create-email">
											{config.localization.email}
										</FieldLabel>
										<InputGroup>
											<InputGroupInput
												autoComplete="off"
												id="admin-create-email"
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
							</form.Field>
							<form.Field name="password">
								{(field) => (
									<Field>
										<FieldLabel htmlFor="admin-create-password">
											{config.localization.password}
										</FieldLabel>
										<InputGroup>
											<InputGroupInput
												autoComplete="new-password"
												id="admin-create-password"
												name={field.name}
												onChange={(event) =>
													field.handleChange(event.target.value)
												}
												required
												type="password"
												value={field.state.value}
											/>
										</InputGroup>
									</Field>
								)}
							</form.Field>
							{canSetRole.isPending ? (
								<Skeleton className="h-16 w-full" />
							) : canSetRole.data?.success ? (
								<FieldSet>
									<FieldLegend variant="label">
										{config.localization.role}
									</FieldLegend>
									<form.Field name="roles">
										{(field) =>
											config.allowMultipleRoles ? (
												<FieldGroup data-slot="checkbox-group">
													{config.roles.map((role) => (
														<Field key={role} orientation="horizontal">
															<Checkbox
																checked={field.state.value.includes(role)}
																id={`admin-create-role-${role}`}
																onCheckedChange={(checked) => {
																	const next = checked
																		? [...field.state.value, role]
																		: field.state.value.filter(
																				(item) => item !== role,
																			);
																	if (next.length) field.handleChange(next);
																}}
															/>
															<FieldLabel htmlFor={`admin-create-role-${role}`}>
																{role}
															</FieldLabel>
														</Field>
													))}
												</FieldGroup>
											) : (
												<RadioGroup
													onValueChange={(role) => field.handleChange([role])}
													value={field.state.value[0] ?? ""}
												>
													{config.roles.map((role) => (
														<Field key={role} orientation="horizontal">
															<RadioGroupItem
																id={`admin-create-role-${role}`}
																value={role}
															/>
															<FieldLabel htmlFor={`admin-create-role-${role}`}>
																{role}
															</FieldLabel>
														</Field>
													))}
												</RadioGroup>
											)
										}
									</form.Field>
								</FieldSet>
							) : null}
							<form.Field name="emailVerified">
								{(field) => (
									<Field orientation="horizontal">
										<Switch
											checked={field.state.value}
											id="admin-create-email-verified"
											onCheckedChange={field.handleChange}
										/>
										<FieldContent>
											<FieldLabel htmlFor="admin-create-email-verified">
												{config.localization.emailVerified}
											</FieldLabel>
										</FieldContent>
									</Field>
								)}
							</form.Field>
							{additionalFields.map((configuredField) => (
								<form.AppField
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
											isPending={createUser.isPending}
										/>
									)}
								</form.AppField>
							))}
						</FieldGroup>
						<FieldError>{getAdminErrorMessage(createUser.error)}</FieldError>
						<DialogFooter>
							<Button onClick={close} type="button" variant="outline">
								{config.localization.cancel}
							</Button>
							<form.AuthFormSubmitButton disabled={createUser.isPending}>
								{config.localization.createUser}
							</form.AuthFormSubmitButton>
						</DialogFooter>
					</form.AuthFormRoot>
				</form.AppForm>
			</DialogContent>
		</Dialog>
	);
}
