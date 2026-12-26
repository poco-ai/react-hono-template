import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@workspace/ui/components/dialog";
import { Label } from "@workspace/ui/components/label";
import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SecretReveal } from "@/components/secret-reveal";

export function OauthClientSecretDialog({
	open,
	onOpenChange,
	title,
	clientId,
	clientSecret,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	clientId: string;
	clientSecret: string;
}) {
	const { t } = useTranslation();

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg" closeLabel={t("common.close")}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>
						{t("oauthProvider.secretDialog.description")}
					</DialogDescription>
				</DialogHeader>

				<Alert variant="destructive">
					<TriangleAlert />
					<AlertTitle>
						{t("oauthProvider.secretDialog.warningTitle")}
					</AlertTitle>
					<AlertDescription>
						{t("oauthProvider.secretDialog.warningDescription")}
					</AlertDescription>
				</Alert>

				<div className="flex flex-col gap-3">
					<div className="flex flex-col gap-1.5">
						<Label>{t("oauthProvider.fields.clientId")}</Label>
						<SecretReveal value={clientId} />
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>{t("oauthProvider.fields.clientSecret")}</Label>
						<SecretReveal value={clientSecret} />
					</div>
				</div>

				<DialogFooter>
					<Button onClick={() => onOpenChange(false)}>
						{t("oauthProvider.secretDialog.done")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
