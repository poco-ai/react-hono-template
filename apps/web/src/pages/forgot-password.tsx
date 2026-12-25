import { useTranslation } from "react-i18next";
import { ForgotPassword } from "@/components/auth/forgot-password";
import { RemoteSsoOnlyCard } from "@/components/auth/remote-sso";
import { PublicAuthScreen } from "@/components/public-auth-screen";
import { useRemoteAuth } from "@/lib/auth/remote-auth";

export function ForgotPasswordPage() {
	const { t } = useTranslation();
	const remoteAuth = useRemoteAuth();

	return (
		<PublicAuthScreen title={t("forgotPassword.title")}>
			{remoteAuth.isSsoOnly ? (
				<RemoteSsoOnlyCard showBackToSignIn />
			) : (
				<ForgotPassword />
			)}
		</PublicAuthScreen>
	);
}
