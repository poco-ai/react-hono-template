import {
	type CreateOauthClientInput,
	createOauthClientSchema,
	DEFAULT_OAUTH_CLIENT_SCOPES,
	OAUTH_GRANT_TYPES,
	OAUTH_TOKEN_ENDPOINT_AUTH_METHODS,
	type OauthClientDto,
	type OauthGrantType,
	type OauthTokenEndpointAuthMethod,
	type UpdateOauthClientInput,
	updateOauthClientSchema,
} from "@workspace/shared";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@workspace/ui/components/select";
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { CircleAlert } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MutationError } from "@/components/mutation-error";

const parseLines = (raw: string): string[] =>
	raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);

const parseScopes = (raw: string): string[] =>
	raw
		.split(/[\s,]+/)
		.map((scope) => scope.trim())
		.filter(Boolean);

export function OauthClientFormDialog({
	open,
	onOpenChange,
	editing,
	pending,
	error,
	onCreate,
	onUpdate,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	editing: OauthClientDto | null;
	pending: boolean;
	error: Error | null;
	onCreate: (input: CreateOauthClientInput) => void;
	onUpdate: (clientId: string, input: UpdateOauthClientInput) => void;
}) {
	const { t } = useTranslation();
	const isEdit = editing !== null;

	const [name, setName] = useState("");
	const [uri, setUri] = useState("");
	const [redirectUrisText, setRedirectUrisText] = useState("");
	const [postLogoutText, setPostLogoutText] = useState("");
	const [scopesText, setScopesText] = useState(
		DEFAULT_OAUTH_CLIENT_SCOPES.join(" "),
	);
	const [authMethod, setAuthMethod] = useState<OauthTokenEndpointAuthMethod>(
		"client_secret_basic",
	);
	const [grantTypes, setGrantTypes] = useState<OauthGrantType[]>([
		"authorization_code",
		"refresh_token",
	]);
	const [requirePKCE, setRequirePKCE] = useState(true);
	const [skipConsent, setSkipConsent] = useState(false);
	const [disabled, setDisabled] = useState(false);
	const [validationError, setValidationError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setValidationError(null);
		if (editing) {
			setName(editing.name ?? "");
			setUri(editing.uri ?? "");
			setRedirectUrisText(editing.redirectUris.join("\n"));
			setPostLogoutText(editing.postLogoutRedirectUris.join("\n"));
			setScopesText(editing.scopes.join(" "));
			setAuthMethod(
				(OAUTH_TOKEN_ENDPOINT_AUTH_METHODS.includes(
					editing.tokenEndpointAuthMethod as OauthTokenEndpointAuthMethod,
				)
					? editing.tokenEndpointAuthMethod
					: "client_secret_basic") as OauthTokenEndpointAuthMethod,
			);
			setGrantTypes(
				editing.grantTypes.filter((g): g is OauthGrantType =>
					OAUTH_GRANT_TYPES.includes(g as OauthGrantType),
				),
			);
			setRequirePKCE(editing.requirePKCE);
			setSkipConsent(editing.skipConsent);
			setDisabled(editing.disabled);
		} else {
			setName("");
			setUri("");
			setRedirectUrisText("");
			setPostLogoutText("");
			setScopesText(DEFAULT_OAUTH_CLIENT_SCOPES.join(" "));
			setAuthMethod("client_secret_basic");
			setGrantTypes(["authorization_code", "refresh_token"]);
			setRequirePKCE(true);
			setSkipConsent(false);
			setDisabled(false);
		}
	}, [open, editing]);

	const isPublic = authMethod === "none";

	const toggleGrantType = (grant: OauthGrantType, checked: boolean) => {
		setGrantTypes((prev) =>
			checked
				? prev.includes(grant)
					? prev
					: [...prev, grant]
				: prev.filter((item) => item !== grant),
		);
	};

	const handleAuthMethodChange = (next: OauthTokenEndpointAuthMethod) => {
		setAuthMethod(next);
		if (next === "none") {
			setRequirePKCE(true);
			setGrantTypes((prev) => prev.filter((g) => g !== "client_credentials"));
		}
	};

	const handleSubmit = (event: FormEvent) => {
		event.preventDefault();
		setValidationError(null);

		const redirectUris = parseLines(redirectUrisText);
		const postLogoutRedirectUris = parseLines(postLogoutText);
		const scopes = parseScopes(scopesText);
		const trimmedUri = uri.trim();

		if (isEdit && editing) {
			const parsed = updateOauthClientSchema.safeParse({
				name,
				uri: trimmedUri || null,
				redirectUris,
				postLogoutRedirectUris,
				scopes,
				skipConsent,
				grantTypes,
				requirePKCE: isPublic ? true : requirePKCE,
				disabled,
			});
			if (!parsed.success) {
				setValidationError(
					parsed.error.issues[0]?.message ?? t("oauthProvider.validationError"),
				);
				return;
			}
			onUpdate(editing.clientId, parsed.data);
			return;
		}

		const parsed = createOauthClientSchema.safeParse({
			name,
			...(trimmedUri ? { uri: trimmedUri } : {}),
			redirectUris,
			postLogoutRedirectUris,
			scopes,
			skipConsent,
			tokenEndpointAuthMethod: authMethod,
			grantTypes,
			requirePKCE: isPublic ? true : requirePKCE,
		});
		if (!parsed.success) {
			setValidationError(
				parsed.error.issues[0]?.message ?? t("oauthProvider.validationError"),
			);
			return;
		}
		onCreate(parsed.data);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="max-h-[90vh] overflow-y-auto sm:max-w-xl"
				closeLabel={t("common.close")}
			>
				<DialogHeader>
					<DialogTitle>
						{isEdit
							? t("oauthProvider.editTitle")
							: t("oauthProvider.createTitle")}
					</DialogTitle>
					<DialogDescription>
						{isEdit
							? t("oauthProvider.editDescription")
							: t("oauthProvider.createDescription")}
					</DialogDescription>
				</DialogHeader>

				<form onSubmit={handleSubmit} className="flex flex-col gap-4">
					{validationError && (
						<Alert variant="destructive">
							<CircleAlert />
							<AlertDescription>{validationError}</AlertDescription>
						</Alert>
					)}
					{error && <MutationError error={error} />}

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="oauth-client-name">
							{t("oauthProvider.fields.name")}
						</Label>
						<Input
							id="oauth-client-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder={t("oauthProvider.placeholders.name")}
							required
						/>
					</div>

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="oauth-client-uri">
							{t("oauthProvider.fields.uri")}
						</Label>
						<Input
							id="oauth-client-uri"
							value={uri}
							onChange={(e) => setUri(e.target.value)}
							placeholder={t("oauthProvider.placeholders.uri")}
						/>
					</div>

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="oauth-redirect-uris">
							{t("oauthProvider.fields.redirectUris")}
						</Label>
						<Textarea
							id="oauth-redirect-uris"
							rows={3}
							value={redirectUrisText}
							onChange={(e) => setRedirectUrisText(e.target.value)}
							placeholder={t("oauthProvider.placeholders.redirectUris")}
							className="font-mono text-xs"
							required
						/>
						<p className="text-muted-foreground text-xs">
							{t("oauthProvider.hints.redirectUris")}
						</p>
					</div>

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="oauth-logout-uris">
							{t("oauthProvider.fields.postLogoutRedirectUris")}
						</Label>
						<Textarea
							id="oauth-logout-uris"
							rows={2}
							value={postLogoutText}
							onChange={(e) => setPostLogoutText(e.target.value)}
							placeholder={t(
								"oauthProvider.placeholders.postLogoutRedirectUris",
							)}
							className="font-mono text-xs"
						/>
					</div>

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="oauth-scopes">
							{t("oauthProvider.fields.scopes")}
						</Label>
						<Input
							id="oauth-scopes"
							value={scopesText}
							onChange={(e) => setScopesText(e.target.value)}
							placeholder={t("oauthProvider.placeholders.scopes")}
							className="font-mono text-xs"
						/>
					</div>

					{!isEdit && (
						<div className="flex flex-col gap-1.5">
							<Label>{t("oauthProvider.fields.authMethod")}</Label>
							<Select
								value={authMethod}
								onValueChange={(value) => {
									if (value) {
										handleAuthMethodChange(
											value as OauthTokenEndpointAuthMethod,
										);
									}
								}}
							>
								<SelectTrigger className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="client_secret_basic">
										{t("oauthProvider.authMethods.client_secret_basic")}
									</SelectItem>
									<SelectItem value="client_secret_post">
										{t("oauthProvider.authMethods.client_secret_post")}
									</SelectItem>
									<SelectItem value="none">
										{t("oauthProvider.authMethods.none")}
									</SelectItem>
								</SelectContent>
							</Select>
						</div>
					)}

					<div className="flex flex-col gap-2">
						<Label>{t("oauthProvider.fields.grantTypes")}</Label>
						<div className="flex flex-wrap gap-4">
							{OAUTH_GRANT_TYPES.map((grant) => {
								const unavailable = isPublic && grant === "client_credentials";
								const checkboxId = `oauth-grant-${grant}`;
								return (
									<div key={grant} className="flex items-center gap-2 text-sm">
										<Checkbox
											id={checkboxId}
											checked={grantTypes.includes(grant)}
											disabled={unavailable}
											onCheckedChange={(checked) =>
												toggleGrantType(grant, checked === true)
											}
										/>
										<Label
											htmlFor={checkboxId}
											className="font-mono text-xs font-normal"
										>
											{grant}
										</Label>
									</div>
								);
							})}
						</div>
					</div>

					<div className="flex flex-col gap-3 rounded-lg border p-3">
						<div className="flex items-center justify-between gap-4">
							<div>
								<Label>{t("oauthProvider.fields.requirePKCE")}</Label>
								<p className="text-muted-foreground text-xs">
									{t("oauthProvider.hints.requirePKCE")}
								</p>
							</div>
							<Switch
								checked={isPublic ? true : requirePKCE}
								disabled={isPublic}
								onCheckedChange={setRequirePKCE}
							/>
						</div>

						<div className="flex items-center justify-between gap-4">
							<div>
								<Label>{t("oauthProvider.fields.skipConsent")}</Label>
								<p className="text-muted-foreground text-xs">
									{t("oauthProvider.hints.skipConsent")}
								</p>
							</div>
							<Switch checked={skipConsent} onCheckedChange={setSkipConsent} />
						</div>

						{isEdit && (
							<div className="flex items-center justify-between gap-4">
								<div>
									<Label>{t("oauthProvider.fields.disabled")}</Label>
									<p className="text-muted-foreground text-xs">
										{t("oauthProvider.hints.disabled")}
									</p>
								</div>
								<Switch checked={disabled} onCheckedChange={setDisabled} />
							</div>
						)}
					</div>

					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={pending}
							onClick={() => onOpenChange(false)}
						>
							{t("common.cancel")}
						</Button>
						<Button type="submit" disabled={pending}>
							{isEdit ? t("common.save") : t("oauthProvider.createAction")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
