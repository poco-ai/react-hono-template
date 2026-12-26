import { Button } from "@workspace/ui/components/button";
import { Spinner } from "@workspace/ui/components/spinner";
import { Textarea } from "@workspace/ui/components/textarea";
import { Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownContent } from "@/components/markdown";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";

export function IssueDescription({
	description,
	disabled,
	onSave,
}: {
	description: string | null;
	disabled?: boolean;
	onSave: (description: string | null) => Promise<boolean>;
}) {
	const { t } = useTranslation();
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [pending, setPending] = useState(false);
	const dirty = editing && draft !== (description ?? "");
	useUnsavedChangesGuard(dirty);

	useEffect(() => {
		if (editing) {
			setDraft(description ?? "");
		}
	}, [editing, description]);

	const save = async () => {
		setPending(true);
		try {
			const ok = await onSave(draft.trim() || null);
			if (ok) {
				setEditing(false);
			}
		} finally {
			setPending(false);
		}
	};

	if (editing) {
		return (
			<div className="flex flex-col gap-2">
				<Textarea
					value={draft}
					aria-label={t("common.description")}
					placeholder={t("issues.descriptionPlaceholder")}
					onChange={(e) => setDraft(e.target.value)}
					rows={8}
					maxLength={20000}
				/>
				<div className="flex items-center gap-2">
					<Button size="sm" disabled={pending} onClick={save}>
						{pending && <Spinner />}
						{t("common.save")}
					</Button>
					<Button
						size="sm"
						variant="ghost"
						disabled={pending}
						onClick={() => setEditing(false)}
					>
						{t("common.cancel")}
					</Button>
				</div>
			</div>
		);
	}

	if (!description) {
		return (
			<Button
				variant="ghost"
				className="text-muted-foreground hover:text-foreground min-h-16 h-auto w-full justify-start rounded-md border border-dashed p-3 text-left text-sm font-normal"
				disabled={disabled}
				onClick={() => setEditing(true)}
			>
				{t("issues.descriptionEmpty")}
			</Button>
		);
	}

	return (
		<div className="group/description relative max-w-3xl rounded-md">
			<div className="pr-8">
				<MarkdownContent>{description}</MarkdownContent>
			</div>
			{!disabled && (
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={t("common.edit")}
					className="text-muted-foreground hover:text-foreground absolute top-0 right-0 opacity-0 transition-opacity group-hover/description:opacity-100 group-focus-within/description:opacity-100 pointer-coarse:opacity-100 max-sm:opacity-100"
					onClick={() => setEditing(true)}
				>
					<Pencil />
				</Button>
			)}
		</div>
	);
}
