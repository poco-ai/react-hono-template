import { getAuthLinkURL } from "@better-auth-ui/core";
import { useAuth } from "@better-auth-ui/react";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import { FieldSeparator } from "@workspace/ui/components/field";
import { Spinner } from "@workspace/ui/components/spinner";
import { cn } from "cn";
import { ExternalLink, LogIn } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { type RemoteAuthSso, useRemoteAuth } from "@/lib/auth/remote-auth";
import { frontendCallbackURL } from "@/lib/auth/safe-redirect";
import { safeExternalUrl } from "@/lib/safe-url";
import { ProviderButtons } from "./provider-buttons";

export function RemoteSsoButton({
	sso,
	className,
}: {
	sso: RemoteAuthSso;
	className?: string;
}) {
	const { authClient, redirectTo } = useAuth();
	const { t } = useTranslation();
	const [isPending, setIsPending] = useState(false);

	const handleSignIn = async () => {
		setIsPending(true);
		try {
			const { error } = await authClient.signIn.social({
				provider: sso.providerId,
				callbackURL: frontendCallbackURL(redirectTo),
				errorCallbackURL: frontendCallbackURL("/login"),
			});
			if (error) {
				toast.error(error.message ?? t("login.failed"));
			}
		} catch {
			toast.error(t("login.failed"));
		} finally {
			setIsPending(false);
		}
	};

	return (
		<Button
			type="button"
			disabled={isPending}
			onClick={() => void handleSignIn()}
			className={cn("w-full", className)}
		>
			{isPending ? <Spinner /> : <LogIn />}
			{t("oauth.continueWith", { provider: sso.name })}
		</Button>
	);
}

export function RemoteSsoOnlyCard({
	showBackToSignIn = false,
	className,
}: {
	showBackToSignIn?: boolean;
	className?: string;
}) {
	const {
		basePaths,
		localization,
		redirectTo,
		socialProviders,
		viewPaths,
		Link,
	} = useAuth();
	const { t } = useTranslation();
	const { sso } = useRemoteAuth();
	const hasSocial = Boolean(socialProviders && socialProviders.length > 0);
	const providerName = sso?.name ?? "SSO";

	return (
		<Card className={cn("w-full max-w-sm", className)}>
			<CardHeader>
				<CardTitle className="text-xl font-semibold">
					{t("oauth.ssoOnlyTitle")}
				</CardTitle>
				<CardDescription>
					{t("oauth.ssoOnlyDescription", { provider: providerName })}
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{sso && <RemoteSsoButton sso={sso} />}
				{sso && hasSocial && (
					<FieldSeparator className="*:data-[slot=field-separator-content]:bg-card text-xs flex items-center">
						{localization.auth.or}
					</FieldSeparator>
				)}
				{hasSocial && <ProviderButtons view="signIn" />}
				{showBackToSignIn && (
					<Link
						href={getAuthLinkURL(
							`${basePaths.auth}/${viewPaths.auth.signIn}`,
							redirectTo,
						)}
						className="self-center text-sm underline underline-offset-4"
					>
						{t("oauth.backToSignIn")}
					</Link>
				)}
			</CardContent>
		</Card>
	);
}

export function RemoteAccountCard({ sso }: { sso: RemoteAuthSso }) {
	const { t } = useTranslation();
	const accountUrl = safeExternalUrl(sso.accountUrl);
	if (!accountUrl) return null;

	return (
		<div>
			<h2 className="text-sm font-semibold mb-3">
				{t("account.managedExternallyTitle")}
			</h2>
			<Card>
				<CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
					<div>
						<p className="text-sm font-medium leading-tight">
							{t("account.manageOnHub", { provider: sso.name })}
						</p>
						<p className="text-muted-foreground text-xs mt-0.5">
							{t("account.managedExternallyDescription", {
								provider: sso.name,
							})}
						</p>
					</div>
					<a
						href={accountUrl}
						target="_blank"
						rel="noopener noreferrer"
						className={cn(
							buttonVariants({ variant: "outline", size: "sm" }),
							"shrink-0",
						)}
					>
						{t("account.manageOnHub", { provider: sso.name })}
						<ExternalLink className="size-3.5" />
					</a>
				</CardContent>
			</Card>
		</div>
	);
}
