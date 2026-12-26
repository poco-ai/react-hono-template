import { useQuery } from "@tanstack/react-query";
import type { RuntimeConfig } from "@workspace/shared";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent } from "@workspace/ui/components/card";
import { Label } from "@workspace/ui/components/label";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Switch } from "@workspace/ui/components/switch";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@workspace/ui/components/tabs";
import { Textarea } from "@workspace/ui/components/textarea";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MutationError } from "@/components/mutation-error";
import { useDocumentTitle } from "@/lib/use-document-title";
import { ChannelEditor } from "./channel-editor";
import {
	type Channel,
	configQuery,
	settingsQuery,
	useUpdatePublicConfig,
} from "./data";

function ChannelSettings() {
	const { t } = useTranslation();
	const { data, error, isPending } = useQuery(settingsQuery());
	const [active, select] = useState<Channel["channel"]>("feishu");
	if (isPending) return <Skeleton className="h-60" />;
	if (!data) return <MutationError error={error} />;
	const channel = data.channels.find((item) => item.channel === active);
	const lockReason = data.disabled
		? "disabled"
		: !data.configured
			? "noKey"
			: null;
	return (
		<div className="space-y-4">
			<MutationError error={error} />
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				{data.channels.map((item) => (
					<Button
						key={item.channel}
						variant="outline"
						aria-pressed={active === item.channel}
						onClick={() => select(item.channel)}
						className="h-auto flex-wrap justify-between gap-1 px-3 py-2.5 aria-pressed:border-ring aria-pressed:bg-muted/50"
					>
						{t(`opsSettings.channel.${item.channel}`)}
						<Badge variant="secondary">
							{t(`opsSettings.status.${item.status}`)}
						</Badge>
					</Button>
				))}
			</div>
			{channel && (
				<ChannelEditor
					key={`${active}-${channel.version}-${lockReason}`}
					item={channel}
					lockReason={lockReason}
					delivery={data.deliveryEnabled}
				/>
			)}
		</div>
	);
}

function PublicEditor({ config }: { config: RuntimeConfig }) {
	const { t } = useTranslation();
	const [maintenance, setMaintenance] = useState(config.maintenance);
	const [announcement, setAnnouncement] = useState(config.announcement ?? "");
	const [confirm, setConfirm] = useState(false);
	const update = useUpdatePublicConfig();
	const changed =
		maintenance !== config.maintenance ||
		(announcement.trim() || null) !== config.announcement;
	return (
		<Card className="max-w-2xl">
			<CardContent className="space-y-5">
				<div className="flex items-center justify-between gap-4">
					<Label htmlFor="maintenance">{t("opsSettings.maintenance")}</Label>
					<Switch
						id="maintenance"
						checked={maintenance}
						onCheckedChange={setMaintenance}
					/>
				</div>
				<div className="space-y-2">
					<Label htmlFor="announcement">{t("opsSettings.announcement")}</Label>
					<Textarea
						id="announcement"
						className="min-h-28"
						value={announcement}
						maxLength={500}
						onChange={(event) => setAnnouncement(event.target.value)}
					/>
					<div className="flex items-center justify-between gap-4">
						<span className="text-xs tabular-nums text-muted-foreground">{`${announcement.length} / 500`}</span>
						<Button
							disabled={!changed || update.isPending}
							onClick={() => setConfirm(true)}
						>
							{t("opsSettings.publishNotice")}
						</Button>
					</div>
				</div>
			</CardContent>
			<ConfirmDialog
				open={confirm}
				onOpenChange={(open) => {
					if (!update.isPending) {
						setConfirm(open);
						update.reset();
					}
				}}
				variant="default"
				title={t("opsSettings.publicConfirm")}
				confirmLabel={t("opsSettings.actions.publish")}
				pending={update.isPending}
				error={update.error}
				onConfirm={() =>
					update.mutate(
						{ previous: config, announcement, maintenance },
						{
							onSuccess: () => {
								toast.success(t("opsSettings.saved"));
								setConfirm(false);
							},
						},
					)
				}
			/>
		</Card>
	);
}

function PublicSettings() {
	const { data, error, isPending } = useQuery(configQuery());
	if (isPending) return <Skeleton className="h-60" />;
	if (!data) return <MutationError error={error} />;
	return (
		<PublicEditor
			key={JSON.stringify([data.announcement, data.maintenance])}
			config={data}
		/>
	);
}

export function OpsSettingsPage() {
	const { t } = useTranslation();
	useDocumentTitle(t("nav.opsSettings"));
	return (
		<div className="space-y-5">
			<h1 className="text-2xl font-semibold tracking-tight">
				{t("nav.opsSettings")}
			</h1>
			<Tabs defaultValue="channels" className="gap-4">
				<TabsList>
					<TabsTrigger value="channels">
						{t("opsSettings.channels")}
					</TabsTrigger>
					<TabsTrigger value="public">
						{t("opsSettings.publicTitle")}
					</TabsTrigger>
				</TabsList>
				<TabsContent value="channels">
					<ChannelSettings />
				</TabsContent>
				<TabsContent value="public">
					<PublicSettings />
				</TabsContent>
			</Tabs>
		</div>
	);
}
