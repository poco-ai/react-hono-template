import { Button } from "@workspace/ui/components/button";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "@workspace/ui/components/popover";
import { Progress } from "@workspace/ui/components/progress";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAiChat } from "@/features/ai/chat-provider";

import { AiPromptForm, type AiPromptFormProps } from "./prompt-form";

/** Inline usage meter; details live in a popover instead of a side column. */
function AiUsageMeter() {
	const { t, i18n } = useTranslation();
	const { usage, usagePercent } = useAiChat();
	const numberFormat = useMemo(
		() => new Intl.NumberFormat(i18n.language),
		[i18n.language],
	);
	const data = usage.data;
	const providerLabel = data?.provider.modelId ?? data?.provider.kind ?? null;

	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={t("ai.usage.title")}
						title={t("ai.usage.title")}
						className="text-muted-foreground h-6 gap-1.5 px-1.5 text-[11px] font-normal tabular-nums"
					/>
				}
			>
				<span
					aria-hidden
					className="bg-muted relative inline-block h-1 w-9 overflow-hidden rounded-full"
				>
					<span
						className="bg-foreground absolute inset-y-0 left-0 rounded-full"
						style={{ width: `${usagePercent}%` }}
					/>
				</span>
				<span>{data ? `${usagePercent}%` : "—"}</span>
			</PopoverTrigger>
			<PopoverContent side="top" align="start" className="w-64 gap-3">
				<PopoverHeader>
					<PopoverTitle>{t("ai.usage.title")}</PopoverTitle>
					<PopoverDescription>{t("ai.usage.month")}</PopoverDescription>
				</PopoverHeader>
				<div className="flex flex-col gap-3">
					<div className="flex items-center justify-between gap-2 text-xs">
						<span className="text-muted-foreground">
							{t("ai.usage.tokens")}
						</span>
						<span className="font-medium tabular-nums">
							{data
								? t("ai.usage.ofLimit", {
										used: numberFormat.format(data.totalTokens),
										limit: numberFormat.format(data.limits.monthlyTokens),
									})
								: "—"}
						</span>
					</div>
					<Progress value={usagePercent} aria-label={t("ai.usage.tokens")} />
					<div className="grid grid-cols-2 gap-2 text-xs">
						<div className="flex flex-col gap-0.5">
							<span className="text-muted-foreground">
								{t("ai.usage.requests")}
							</span>
							<span className="font-medium tabular-nums">
								{data ? numberFormat.format(data.requests) : "—"}
							</span>
						</div>
						<div className="flex flex-col gap-0.5">
							<span className="text-muted-foreground">
								{t("ai.usage.toolCalls")}
							</span>
							<span className="font-medium tabular-nums">
								{data ? numberFormat.format(data.toolCalls) : "—"}
							</span>
						</div>
					</div>
					<p className="text-muted-foreground text-[11px]">
						{data
							? [
									t("ai.usage.limits", {
										plan: t(
											data.limits.plan === "pro"
												? "ai.usage.planPro"
												: "ai.usage.planFree",
										),
									}),
									providerLabel,
								]
									.filter(Boolean)
									.join(" · ")
							: "—"}
					</p>
				</div>
			</PopoverContent>
		</Popover>
	);
}

export function AiComposer(
	props: Omit<AiPromptFormProps, "stop" | "streaming" | "usage">,
) {
	const { stop, streaming, availability } = useAiChat();
	return (
		<AiPromptForm
			{...props}
			stop={stop}
			streaming={streaming}
			disabled={props.disabled || availability !== "ready"}
			usage={<AiUsageMeter />}
		/>
	);
}
