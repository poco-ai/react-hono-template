import { useTranslation } from "react-i18next";
import { RemoteAccountCard } from "@/components/auth/remote-sso";
import { UserProfile } from "@/components/auth/settings/account/user-profile";
import { SecuritySettings } from "@/components/auth/settings/security/security-settings";
import { Appearance } from "@/components/auth/theme/appearance";
import { useRemoteAuth } from "@/lib/auth/remote-auth";
import { useDocumentTitle } from "@/lib/use-document-title";

export function AccountPage() {
	const { t } = useTranslation();
	const remoteAuth = useRemoteAuth();
	useDocumentTitle(t("account.title"));

	return (
		<div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
			<div>
				<h1 className="text-lg font-medium">{t("account.title")}</h1>
			</div>
			<UserProfile />
			{remoteAuth.isSsoOnly && remoteAuth.sso?.accountUrl && (
				<RemoteAccountCard sso={remoteAuth.sso} />
			)}
			<SecuritySettings />
			<Appearance />
		</div>
	);
}
