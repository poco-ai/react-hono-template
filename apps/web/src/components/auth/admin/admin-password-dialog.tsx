"use client";

import type { AdminAuthClient } from "@better-auth-ui/core/plugins/admin";
import { useAuth, useAuthPlugin } from "@better-auth-ui/react";
import { Button } from "@workspace/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@workspace/ui/components/dialog";
import { Field, FieldError, FieldLabel } from "@workspace/ui/components/field";
import {
	InputGroup,
	InputGroupInput,
} from "@workspace/ui/components/input-group";
import { type FormEvent, useState } from "react";
import { useSetAdminUserPassword } from "@/features/admin/data";
import { adminPlugin } from "@/lib/auth/admin-plugin";
import { getAdminErrorMessage } from "./admin-user-policy";

export function PasswordDialog({
	open,
	onOpenChange,
	userId,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	userId?: string;
}) {
	const auth = useAuth<AdminAuthClient>();
	const config = useAuthPlugin(adminPlugin);
	const [password, setPassword] = useState("");
	const [errorMessage, setErrorMessage] = useState<string>();
	const mutation = useSetAdminUserPassword(auth.authClient, () => {
		setTimeout(() => mutation.reset(), 0);
	});
	const close = () => {
		setPassword("");
		setErrorMessage(undefined);
		mutation.reset();
		onOpenChange(false);
	};
	const submit = (event: FormEvent) => {
		event.preventDefault();
		setErrorMessage(undefined);
		if (userId)
			mutation.mutate(
				{ userId, newPassword: password },
				{
					onError: (error) => setErrorMessage(getAdminErrorMessage(error)),
					onSuccess: close,
				},
			);
	};
	return (
		<Dialog
			open={open}
			onOpenChange={(value) => (value ? onOpenChange(true) : close())}
		>
			<DialogContent>
				<form className="flex flex-col gap-4" onSubmit={submit}>
					<DialogHeader>
						<DialogTitle>{config.localization.setPassword}</DialogTitle>
						<DialogDescription>
							{config.localization.userDetails}
						</DialogDescription>
					</DialogHeader>
					<Field data-invalid={Boolean(errorMessage)}>
						<FieldLabel htmlFor="admin-new-password">
							{config.localization.password}
						</FieldLabel>
						<InputGroup>
							<InputGroupInput
								aria-invalid={Boolean(errorMessage)}
								autoComplete="new-password"
								id="admin-new-password"
								onChange={(event) => setPassword(event.target.value)}
								required
								type="password"
								value={password}
							/>
						</InputGroup>
						<FieldError>{errorMessage}</FieldError>
					</Field>
					<DialogFooter>
						<Button onClick={close} type="button" variant="outline">
							{config.localization.cancel}
						</Button>
						<Button disabled={!password || mutation.isPending} type="submit">
							{config.localization.setPassword}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
