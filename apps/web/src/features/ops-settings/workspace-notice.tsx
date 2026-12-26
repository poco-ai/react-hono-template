import { useQuery } from "@tanstack/react-query";
import { Alert, AlertTitle } from "@workspace/ui/components/alert";
import { Megaphone } from "lucide-react";
import { useTranslation } from "react-i18next";
import { configQuery } from "./data";

export function WorkspaceNotice() {
	const { t } = useTranslation();
	const { data } = useQuery(configQuery());
	if (!data?.maintenance && !data?.announcement) return null;
	return (
		<Alert
			role="status"
			className="rounded-none border-x-0 border-t-0 bg-muted/50 px-4"
		>
			<Megaphone />
			{data.maintenance && (
				<AlertTitle>{t("opsSettings.maintenanceNotice")}</AlertTitle>
			)}
			{data.announcement && (
				<div className="min-w-0 whitespace-pre-wrap wrap-anywhere">
					{data.announcement}
				</div>
			)}
		</Alert>
	);
}
