import type { OpsCredential } from "@api/core/lib/ports/ops";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@workspace/ui/components/card";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { cn } from "@workspace/ui/lib/utils";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MutationError } from "@/components/mutation-error";
import { formatDateTime } from "@/lib/format";
import {
	type Channel,
	type Check,
	checkCredential,
	useSaveRevision,
} from "./data";

type Confirmation =
	| { action: "publish" | "send" | "revoke" }
	| { action: "restore"; version: number };
const fields = {
	feishu: ["url", "secret"],
	wecom: ["url"],
	discord: ["url"],
	telegram: ["token", "chatId"],
} as const;
const limits = { url: 512, secret: 256, token: 160, chatId: 32 };

export function ChannelEditor({
	item,
	lockReason,
	delivery,
}: {
	item: Channel;
	lockReason: "disabled" | "noKey" | null;
	delivery: boolean;
}) {
	const { t } = useTranslation();
	const { channel, version, status } = item;
	const locked = lockReason !== null;
	const warning = lockReason ?? (delivery ? null : "noDelivery");
	const save = useSaveRevision();
	const [label, setLabel] = useState("");
	const [credential, setCredential] = useState<OpsCredential>({});
	const [result, setResult] = useState<Check | null>(null);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<Error | null>(null);
	const [confirm, setConfirm] = useState<Confirmation | null>(null);
	const allowedLabel = /^[\p{L}\d _.-]{1,40}$/u.test(label.trim());
	const invalidLabel = !!label && !allowedLabel;
	const complete = fields[channel].every(
		(key) => key === "secret" || credential[key]?.trim(),
	);
	const validated =
		result && result.status !== "invalid" && result.status !== "disabled";
	const name = t(`opsSettings.channel.${channel}`);
	const action = confirm?.action ?? "publish";
	const ask = (next: Confirmation | null) => {
		setError(null);
		setConfirm(next);
	};

	async function execute(request: Confirmation | null) {
		setPending(true);
		setError(null);
		try {
			if (!request || request.action === "send") {
				setResult(
					await checkCredential(
						channel,
						credential,
						request?.action === "send",
					),
				);
			} else {
				const base = { channel, version };
				const saved = await save(
					request.action === "publish"
						? { ...base, action: "publish", label: label.trim(), credential }
						: request.action === "restore"
							? { ...base, action: "restore", restoreVersion: request.version }
							: { ...base, action: "revoke" },
				);
				setCredential({});
				setLabel("");
				setResult(null);
				toast.success(
					t("opsSettings.versionSaved", { name, version: saved.version }),
				);
			}
			setConfirm(null);
		} catch (cause) {
			setError(cause instanceof Error ? cause : new Error());
		} finally {
			setPending(false);
		}
	}

	return (
		<div
			className={cn(
				"grid items-start gap-4",
				version > 0 ? "lg:grid-cols-[3fr_2fr]" : "max-w-2xl",
			)}
		>
			<Card className="ph-no-capture min-w-0">
				<CardHeader className="flex flex-wrap items-center justify-between gap-2">
					<CardTitle>{t("opsSettings.newCredential", { name })}</CardTitle>
					{warning && (
						<Badge variant="outline">{t(`opsSettings.${warning}`)}</Badge>
					)}
				</CardHeader>
				<CardContent className="space-y-4">
					<fieldset disabled={pending || locked} className="min-w-0 space-y-4">
						<div className="space-y-2">
							<Label htmlFor="channel-label">{t("opsSettings.label")}</Label>
							<Input
								id="channel-label"
								autoComplete="off"
								maxLength={40}
								value={label}
								aria-invalid={invalidLabel}
								aria-describedby={
									invalidLabel ? "channel-label-error" : undefined
								}
								onChange={(event) => setLabel(event.target.value)}
							/>
							{invalidLabel && (
								<p
									id="channel-label-error"
									className="text-xs text-destructive"
								>
									{t("opsSettings.invalidLabel")}
								</p>
							)}
						</div>
						{fields[channel].map((key) => (
							<div key={key} className="space-y-2">
								<Label htmlFor={key}>{t(`opsSettings.fields.${key}`)}</Label>
								<Input
									id={key}
									type="password"
									autoComplete="new-password"
									spellCheck={false}
									maxLength={limits[key]}
									value={credential[key] ?? ""}
									onChange={(event) => {
										setCredential({ ...credential, [key]: event.target.value });
										setResult(null);
										setError(null);
									}}
								/>
							</div>
						))}
						<div className="flex flex-wrap items-center gap-2">
							<Button
								variant="outline"
								disabled={!complete}
								onClick={() => execute(null)}
							>
								{t("opsSettings.check")}
							</Button>
							<Button
								variant="outline"
								disabled={!delivery || !validated}
								onClick={() => ask({ action: "send" })}
							>
								{t("opsSettings.actions.send")}
							</Button>
							<Button
								className="sm:ml-auto"
								disabled={
									!allowedLabel || !validated || result?.status === "failed"
								}
								onClick={() => ask({ action: "publish" })}
							>
								{t("opsSettings.actions.publish")}
							</Button>
						</div>
					</fieldset>
					{!confirm && <MutationError error={error} />}
					{result && (
						<p role="status" className="text-sm text-muted-foreground">
							{t(`opsSettings.checkStatus.${result.status}`)}
							{result.latencyMs > 0 &&
								t("opsSettings.latency", { ms: result.latencyMs })}
						</p>
					)}
				</CardContent>
			</Card>
			{version > 0 && (
				<Card className="min-w-0">
					<CardHeader>
						<CardTitle>{t("opsSettings.history")}</CardTitle>
					</CardHeader>
					<CardContent className="space-y-3">
						<ol className="divide-y">
							{item.history.map((row) => (
								<li
									key={row.version}
									className="flex items-center justify-between gap-3 py-3 first:pt-0"
								>
									<div className="min-w-0 space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<Badge
												variant="secondary"
												title={
													row.version === version &&
													item.keyId &&
													status === "ready"
														? t("opsSettings.key", { id: item.keyId })
														: undefined
												}
											>
												{t("opsSettings.version", { version: row.version })}
											</Badge>
											<span className="wrap-anywhere">{row.label}</span>
										</div>
										<div className="text-xs text-muted-foreground">
											{formatDateTime(row.createdAt)}
										</div>
									</div>
									{row.canRestore && (
										<Button
											disabled={locked || pending}
											size="sm"
											variant="outline"
											onClick={() =>
												ask({ action: "restore", version: row.version })
											}
										>
											{t("opsSettings.actions.restore")}
										</Button>
									)}
								</li>
							))}
						</ol>
						{status !== "revoked" && (
							<Button
								size="sm"
								variant="destructive"
								disabled={pending}
								onClick={() => ask({ action: "revoke" })}
							>
								{t("opsSettings.actions.revoke")}
							</Button>
						)}
					</CardContent>
				</Card>
			)}
			<ConfirmDialog
				open={!!confirm}
				onOpenChange={(open) => {
					if (!open && !pending) ask(null);
				}}
				variant={action === "revoke" ? "destructive" : "default"}
				title={t(`opsSettings.confirm.${action}`, {
					name,
					version:
						confirm?.action === "restore" ? confirm.version : version + 1,
					label: label.trim(),
				})}
				confirmLabel={t(`opsSettings.actions.${action}`)}
				pending={pending}
				error={error}
				onConfirm={() => execute(confirm)}
			/>
		</div>
	);
}
