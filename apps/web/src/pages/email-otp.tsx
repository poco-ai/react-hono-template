import { useTranslation } from "react-i18next";
import { EmailOtp } from "@/components/auth/email-otp/email-otp";
import { RemoteSsoOnlyCard } from "@/components/auth/remote-sso";
import { PublicAuthScreen } from "@/components/public-auth-screen";
import { useRemoteAuth } from "@/lib/auth/remote-auth";

export function EmailOtpPage() {
	const { t } = useTranslation();
	const remoteAuth = useRemoteAuth();

	return (
		<PublicAuthScreen title={t("emailOtp.title")}>
			{remoteAuth.isSsoOnly ? (
				<RemoteSsoOnlyCard showBackToSignIn />
			) : (
				<EmailOtp />
			)}
		</PublicAuthScreen>
	);
}
