import { useTranslation } from "react-i18next";
import { RemoteSsoOnlyCard } from "@/components/auth/remote-sso";
import { ResetPassword } from "@/components/auth/reset-password";
import { PublicAuthScreen } from "@/components/public-auth-screen";
import { useRemoteAuth } from "@/lib/auth/remote-auth";

export function ResetPasswordPage() {
	const { t } = useTranslation();
	const remoteAuth = useRemoteAuth();

	return (
		<PublicAuthScreen title={t("resetPassword.title")}>
			{remoteAuth.isSsoOnly ? (
				<RemoteSsoOnlyCard showBackToSignIn />
			) : (
				<ResetPassword />
			)}
		</PublicAuthScreen>
	);
}
