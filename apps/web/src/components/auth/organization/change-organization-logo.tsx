"use client";

import { fileToBase64 } from "@better-auth-ui/core";
import type { OrganizationAuthClient } from "@better-auth-ui/core/plugins/organization";
import { useAuth, useAuthPlugin } from "@better-auth-ui/react";
import {
	useActiveOrganization,
	useHasPermission,
	useUpdateOrganization,
} from "@better-auth-ui/react/plugins/organization";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Label } from "@workspace/ui/components/label";
import { Spinner } from "@workspace/ui/components/spinner";
import { cn } from "cn";
import { Trash2, Upload } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { useOrgWriteLocked } from "@/features/organizations/org-write-lock";
import { organizationPlugin } from "@/lib/auth/organization-plugin";
import { OrganizationLogo } from "./organization-logo";

export type ChangeOrganizationLogoProps = {
	className?: string;
};

export function ChangeOrganizationLogo({
	className,
}: ChangeOrganizationLogoProps) {
	const { authClient, localization } = useAuth<OrganizationAuthClient>();
	const locked = useOrgWriteLocked();
	const {
		organizationMedia,
		logo,
		localization: organizationLocalization,
	} = useAuthPlugin(organizationPlugin);

	const { data: activeOrganization, isPending: activeOrganizationPending } =
		useActiveOrganization(authClient);
	const canUpdate = useHasPermission(authClient, {
		permissions: { organization: ["update"] },
	});

	const { mutate: updateOrganization, isPending: updatePending } =
		useUpdateOrganization(authClient);

	const fileInputRef = useRef<HTMLInputElement>(null);
	const [isUploading, setIsUploading] = useState(false);
	const [isDeleting, setIsDeleting] = useState(false);

	const isPending = updatePending || isUploading || isDeleting;

	async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
		const file = e.target.files?.[0];
		if (locked || !file || !activeOrganization || !canUpdate.data?.success)
			return;

		e.target.value = "";

		setIsUploading(true);

		try {
			const resized =
				(await logo.resize?.(file, logo.size, logo.extension)) || file;

			const image = organizationMedia
				? await organizationMedia.uploadOrganizationLogo(
						activeOrganization.id,
						resized,
					)
				: (await logo.upload?.(resized)) || (await fileToBase64(resized));

			updateOrganization(
				{ organizationId: activeOrganization.id, data: { logo: image } },
				{
					onSuccess: () =>
						toast.success(organizationLocalization.logoChangedSuccess),
					onSettled: () => setIsUploading(false),
				},
			);
		} catch (error) {
			setIsUploading(false);
			console.error("[Better Auth UI] Image operation failed", error);
			toast.error(localization.errors.imageUploadFailed);
		}
	}

	async function handleDelete() {
		if (locked || !activeOrganization || !canUpdate.data?.success) return;
		const currentLogo = activeOrganization?.logo;

		updateOrganization(
			{ organizationId: activeOrganization.id, data: { logo: "" } },
			{
				onSuccess: async () => {
					if (!currentLogo) {
						toast.success(organizationLocalization.logoDeletedSuccess);
						return;
					}

					setIsDeleting(true);
					try {
						if (organizationMedia)
							await organizationMedia.deleteOrganizationLogo(
								activeOrganization.id,
								currentLogo,
							);
						else await logo.delete?.(currentLogo);
						toast.success(organizationLocalization.logoDeletedSuccess);
					} catch (error) {
						console.error("[Better Auth UI] Image operation failed", error);
						toast.error(localization.errors.imageDeleteFailed);
					} finally {
						setIsDeleting(false);
					}
				},
			},
		);
	}

	if (!logo.enabled) {
		return null;
	}

	return (
		<div className={cn("flex flex-col gap-1", className)}>
			<Label aria-disabled={!activeOrganization}>
				{organizationLocalization.logo}
			</Label>

			<input
				ref={fileInputRef}
				type="file"
				accept="image/*"
				className="hidden"
				onChange={handleFileChange}
			/>

			<div className="flex items-center gap-4">
				{canUpdate.data?.success ? (
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="h-auto w-auto rounded-full p-0"
						disabled={locked || !activeOrganization || isPending}
						onClick={() => fileInputRef.current?.click()}
					>
						<OrganizationLogo
							size="lg"
							isPending={activeOrganizationPending}
							organization={activeOrganization}
						/>
					</Button>
				) : (
					<OrganizationLogo
						size="lg"
						isPending={activeOrganizationPending}
						organization={activeOrganization}
					/>
				)}

				{(canUpdate.isPending || canUpdate.data?.success) && (
					<DropdownMenu>
						<DropdownMenuTrigger
							className={cn(
								buttonVariants({ size: "sm", variant: "secondary" }),
							)}
							disabled={
								locked ||
								!activeOrganization ||
								isPending ||
								canUpdate.isPending
							}
						>
							{isPending && <Spinner />}

							{organizationLocalization.changeLogo}
						</DropdownMenuTrigger>

						<DropdownMenuContent align="start" className="min-w-fit">
							<DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
								<Upload className="text-muted-foreground" />

								{organizationLocalization.uploadLogo}
							</DropdownMenuItem>

							<DropdownMenuItem
								disabled={!activeOrganization?.logo}
								onClick={handleDelete}
								variant="destructive"
							>
								<Trash2 />

								{organizationLocalization.deleteLogo}
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
		</div>
	);
}
