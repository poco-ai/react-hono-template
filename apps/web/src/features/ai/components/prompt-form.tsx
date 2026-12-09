import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupTextarea,
} from "@workspace/ui/components/input-group";
import { cn } from "@workspace/ui/lib/utils";
import { ArrowUp, Hash, Square } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export type AiPromptFormProps = {
	contextLabel?: string | null;
	compact?: boolean;
	onPrompt: (text: string) => Promise<string | null>;
	disabled?: boolean;
	className?: string;
	stop: () => void;
	streaming: boolean;
	usage?: ReactNode;
};

export function AiPromptForm({
	contextLabel,
	compact = false,
	onPrompt,
	disabled = false,
	className,
	stop,
	streaming,
	usage,
}: AiPromptFormProps) {
	const { t } = useTranslation();
	const [value, setValue] = useState("");

	const [submitting, setSubmitting] = useState(false);
	const submittingRef = useRef(false);
	const canSend =
		value.trim().length > 0 && !streaming && !submitting && !disabled;

	const submit = async () => {
		if (!canSend || submittingRef.current) {
			return;
		}
		const prompt = value;
		submittingRef.current = true;
		setSubmitting(true);
		try {
			if (await onPrompt(prompt)) {
				setValue((current) => (current === prompt ? "" : current));
			}
		} finally {
			submittingRef.current = false;
			setSubmitting(false);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (
			event.key === "Enter" &&
			!event.shiftKey &&
			!event.nativeEvent.isComposing
		) {
			event.preventDefault();
			void submit();
		}
	};

	return (
		<form
			className={cn("border-t bg-background p-3", compact && "p-2", className)}
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<InputGroup
				className={cn("mx-auto w-full", compact ? "max-w-full" : "max-w-3xl")}
			>
				<InputGroupTextarea
					value={value}
					rows={compact ? 2 : 3}
					placeholder={t("ai.composerPlaceholder")}
					aria-label={t("ai.composerPlaceholder")}
					disabled={disabled}
					onChange={(event) => setValue(event.target.value)}
					onKeyDown={onKeyDown}
				/>
				<InputGroupAddon
					align="block-end"
					className="flex-wrap justify-between gap-2 border-t px-2 pt-2 pb-1.5 [.border-t]:pt-2"
				>
					<div className="flex min-w-0 flex-1 items-center gap-2">
						<Badge
							variant={contextLabel ? "outline" : "ghost"}
							className="max-w-[min(18rem,45%)] min-w-0"
						>
							<Hash />
							<span className="truncate">
								{contextLabel ?? t("ai.context.none")}
							</span>
						</Badge>
						{usage}
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{compact ? null : (
							<span className="text-muted-foreground hidden text-[11px] sm:inline">
								{t("ai.composerHint")}
							</span>
						)}
						{streaming ? (
							<Button
								type="button"
								size="icon-sm"
								variant="secondary"
								aria-label={t("ai.stop")}
								title={t("ai.stop")}
								onClick={stop}
							>
								<Square />
							</Button>
						) : (
							<Button
								type="submit"
								size="icon-sm"
								aria-label={t("ai.send")}
								title={t("ai.send")}
								disabled={!canSend}
							>
								<ArrowUp />
							</Button>
						)}
					</div>
				</InputGroupAddon>
			</InputGroup>
		</form>
	);
}
