import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { RemoteSsoOnlyCard } from "@/components/auth/remote-sso";
import { SignUp } from "@/components/auth/sign-up";
import { PublicAuthScreen } from "@/components/public-auth-screen";
import { bootstrapQuery } from "@/features/auth/data";
import { useRemoteAuth } from "@/lib/auth/remote-auth";

export function RegisterPage() {
	const { t } = useTranslation();
	const { data: bootstrap } = useQuery(bootstrapQuery());
	const remoteAuth = useRemoteAuth();

	return (
		<PublicAuthScreen
			title={t("register.title")}
			notice={
				!remoteAuth.isSsoOnly && bootstrap?.hasAdmin === false ? (
					<p className="text-muted-foreground w-full text-center text-sm">
						{t("register.description")}
					</p>
				) : null
			}
		>
			{remoteAuth.isSsoOnly ? (
				<RemoteSsoOnlyCard showBackToSignIn />
			) : (
				<SignUp />
			)}
		</PublicAuthScreen>
	);
}
