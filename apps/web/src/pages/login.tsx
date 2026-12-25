import { useTranslation } from "react-i18next";
import { RemoteSsoOnlyCard } from "@/components/auth/remote-sso";
import { SignIn } from "@/components/auth/sign-in";
import { PublicAuthScreen } from "@/components/public-auth-screen";
import { useRemoteAuth } from "@/lib/auth/remote-auth";

export function LoginPage() {
	const { t } = useTranslation();
	const remoteAuth = useRemoteAuth();

	return (
		<PublicAuthScreen
			title={t("login.title")}
			notice={
				remoteAuth.isSsoOnly && remoteAuth.sso ? (
					<p className="text-muted-foreground w-full text-center text-sm">
						{t("oauth.ssoOnlyNotice", { provider: remoteAuth.sso.name })}
					</p>
				) : null
			}
		>
			{remoteAuth.isSsoOnly && !remoteAuth.sso ? (
				<RemoteSsoOnlyCard />
			) : (
				<SignIn />
			)}
		</PublicAuthScreen>
	);
}
