import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { mcp as mcpPlugin } from "@better-auth/mcp";
import { oauthProvider as oauthProviderPlugin } from "@better-auth/oauth-provider";
import { ApiError, ApiErrorCode } from "@workspace/shared";
import type { BetterAuthPlugin } from "better-auth";
import { betterAuth } from "better-auth";
import {
	APIError,
	createAuthMiddleware,
	getSessionFromCtx,
} from "better-auth/api";
import {
	admin,
	captcha,
	emailOTP,
	genericOAuth,
	jwt,
	organization,
} from "better-auth/plugins";
import { eq } from "drizzle-orm";
import * as authSchema from "../../db/auth-schema";
import { getSqlDialect, type SqlDialect } from "../../db/dialect";
import type { Database } from "../../db/types";
import { isNonLoopbackHttpsOrigin } from "../platform/origins";
import type { AuthPolicyService } from "../services/auth-policy.service";
import { ac, hasAdminRole, roles } from "./access";
import {
	type EmailDeliveryConfig,
	sendInvitationEmail,
	sendOtpEmail,
	sendPasswordResetEmail,
	sendVerificationEmail,
} from "./email";
import type { AnalyticsPort } from "./ports/analytics";
import {
	DEFAULT_LOCAL_AUTH_CONFIG,
	isLocalAuthPathDisabled,
	LOCAL_AUTH_DISABLED_MESSAGE,
	type ResolvedAuthModeConfig,
} from "./remote-auth";
import {
	enabledSocialProviders,
	type SocialProvidersConfig,
} from "./social-providers";
import {
	resolveTurnstileConfig,
	TURNSTILE_PROTECTED_AUTH_ENDPOINTS,
	type TurnstileConfig,
} from "./turnstile";
import { isLoopbackHost } from "./url";

/**
 * Password-reset delivery: Resend when configured, otherwise the explicit
 * local insecure-logging fallback. Production fails closed so reset tokens
 * never reach logs.
 */
export const createResetPasswordSender = ({
	email,
	allowInsecureLogging,
}: {
	email?: EmailDeliveryConfig;
	allowInsecureLogging: boolean;
}) => {
	return async ({
		user,
		url,
	}: {
		user: { email?: string | null };
		url: string;
	}) => {
		if (!user.email) {
			throw new ApiError(
				ApiErrorCode.SERVICE_UNAVAILABLE,
				"Password reset requires an email address.",
			);
		}
		await sendPasswordResetEmail(
			{ to: user.email, url },
			{ ...(email ?? {}), allowInsecureLogging },
		);
	};
};

export const authStatusFor = (status: number) => {
	switch (status) {
		case 400:
			return "BAD_REQUEST";
		case 401:
			return "UNAUTHORIZED";
		case 403:
			return "FORBIDDEN";
		case 404:
			return "NOT_FOUND";
		case 409:
			return "CONFLICT";
		case 429:
			return "TOO_MANY_REQUESTS";
		case 503:
			return "SERVICE_UNAVAILABLE";
		default:
			return status >= 500 ? "INTERNAL_SERVER_ERROR" : "BAD_REQUEST";
	}
};

const rethrowAsAuthError = (error: unknown): never => {
	if (error instanceof ApiError)
		throw new APIError(authStatusFor(error.status), {
			message: error.message,
			code: error.code,
		});
	throw error;
};

/** Organization mutations that must respect the billing freeze. */
const FROZEN_ORG_MUTATIONS = new Set([
	"/organization/update",
	"/organization/delete",
	"/organization/invite-member",
	"/organization/cancel-invitation",
	"/organization/accept-invitation",
	"/organization/reject-invitation",
	"/organization/remove-member",
	"/organization/update-member-role",
	"/organization/update-team",
	"/organization/create-team",
	"/organization/remove-team",
	"/organization/add-team-member",
	"/organization/remove-team-member",
	"/organization/create-role",
	"/organization/update-role",
	"/organization/delete-role",
	"/organization/leave",
]);

/** Admin mutations that must go through the shared self/admin guards. */
const ADMIN_MUTATIONS = {
	"/admin/set-role": "set-role",
	"/admin/ban-user": "ban-user",
	"/admin/remove-user": "remove-user",
	"/admin/set-user-password": "set-password",
	"/admin/impersonate-user": "impersonate",
	"/admin/revoke-user-sessions": "revoke-sessions",
	// `/admin/revoke-user-session` takes a session token, not a user id, so it
	// cannot be target-guarded without an extra session lookup.
} as const;

/** Endpoints that cannot work without a configured email transport. */
const EMAIL_DEPENDENT_PATHS = new Set([
	"/email-otp/send-verification-otp",
	"/email-otp/request-password-reset",
	"/forget-password/email-otp",
	"/email-otp/request-email-change",
	"/request-password-reset",
	"/send-verification-email",
]);

const TURNSTILE_PROTECTED_PATH_SET = new Set<string>(
	TURNSTILE_PROTECTED_AUTH_ENDPOINTS,
);

const OAUTH_CLIENT_MANAGEMENT_PATHS = new Set([
	"/oauth2/create-client",
	"/oauth2/get-client",
	"/oauth2/get-clients",
	"/oauth2/update-client",
	"/oauth2/delete-client",
	"/oauth2/client/rotate-secret",
]);

const mergeOauthScopes = (
	primary: readonly string[],
	secondary: readonly string[],
): string[] => {
	const merged = new Set<string>();
	for (const scope of primary) merged.add(scope);
	for (const scope of secondary) merged.add(scope);
	return [...merged];
};

const isOauthAdmin = ({ user }: { user?: Record<string, unknown> }) =>
	hasAdminRole(typeof user?.role === "string" ? user.role : null);

const allowLoopbackRedirectUri = (url: URL) =>
	url.protocol === "http:" &&
	!url.username &&
	!url.password &&
	isLoopbackHost(url.hostname);

export type OauthProviderAuthConfig = {
	enabled: boolean;
	loginPage: string;
	consentPage: string;
	scopes: readonly string[];
	/**
	 * Enables RFC 7591 dynamic client registration, including unauthenticated
	 * registration. Local/dev only.
	 */
	dcrEnabled: boolean;
};

export type McpAuthConfig = {
	enabled: boolean;
	/** Canonical MCP protected-resource URL used as the token audience. */
	resource: string;
	loginPage: string;
	consentPage: string;
	scopes: readonly string[];
	/**
	 * Enables RFC 7591 dynamic client registration, including unauthenticated
	 * registration. Intended for local/dev only: any party could register a
	 * client. Production should use CIMD or manually provisioned clients.
	 */
	dcrEnabled: boolean;
};

export const createAuth = ({
	db,
	secret,
	trustedOrigins,
	policy,
	baseURL,
	appWebUrl,
	social,
	remoteAuth = DEFAULT_LOCAL_AUTH_CONFIG,
	turnstile,
	email,
	mcp,
	oauthProvider,
	allowInsecureLogging = false,
	posthogSendPii = false,
	onOrganizationCreated,
	onMemberAudit,
	analytics,
	dialect = getSqlDialect(),
}: {
	db: Database;
	secret: string;
	trustedOrigins: string[];
	policy: AuthPolicyService;
	baseURL?: string;
	appWebUrl?: string;
	social?: SocialProvidersConfig;
	remoteAuth?: ResolvedAuthModeConfig;
	turnstile?: TurnstileConfig;
	email?: EmailDeliveryConfig;
	mcp?: McpAuthConfig;
	oauthProvider?: OauthProviderAuthConfig;
	analytics?: AnalyticsPort;
	dialect?: SqlDialect;
	/** Local-only: log password-reset links and OTP codes to the Worker console. */
	allowInsecureLogging?: boolean;
	/** Explicit opt-in before sending raw user email/name to PostHog identify. */
	posthogSendPii?: boolean;
	/**
	 * Seeds organization-owned defaults (workflow statuses). Runs inside the
	 * better-auth organization creation hook, after the org row exists.
	 */
	onOrganizationCreated?: (orgId: string) => Promise<unknown>;
	onMemberAudit?: (event: {
		orgId: string;
		actorId: string | null;
		action: "member.invited" | "member.removed" | "member.role_changed";
		targetType: string;
		targetId: string | null;
		before?: Record<string, unknown> | null;
		after?: Record<string, unknown> | null;
	}) => Promise<unknown>;
}) => {
	const providers = enabledSocialProviders(social);
	const trimmedBaseURL = baseURL?.trim();
	const oauth: {
		baseURL?: string;
		socialProviders?: {
			github?: { clientId: string; clientSecret: string };
			google?: { clientId: string; clientSecret: string };
		};
		account?: {
			accountLinking: {
				enabled: boolean;
				disableImplicitLinking: boolean;
				trustedProviders?: string[];
				requireLocalEmailVerified?: boolean;
			};
		};
	} = {};
	if (trimmedBaseURL) oauth.baseURL = trimmedBaseURL;
	if (providers.length > 0) {
		const github = social?.github;
		const google = social?.google;
		oauth.socialProviders = {
			...(providers.includes("github") && github
				? {
						github: {
							clientId: github.clientId,
							clientSecret: github.clientSecret,
						},
					}
				: {}),
			...(providers.includes("google") && google
				? {
						google: {
							clientId: google.clientId,
							clientSecret: google.clientSecret,
						},
					}
				: {}),
		};
	}
	if (remoteAuth.mode === "remote" && remoteAuth.remote) {
		// Trust only the configured central IdP for implicit account linking;
		// keep requireLocalEmailVerified enabled so unverified local rows
		// cannot be hijacked.
		oauth.account = {
			accountLinking: {
				enabled: true,
				disableImplicitLinking: false,
				trustedProviders: [remoteAuth.remote.providerId],
				requireLocalEmailVerified: true,
			},
		};
	} else if (providers.length > 0) {
		// Emails are not verified without an email provider, so implicit
		// linking would attach a later OAuth login to an unverified account.
		oauth.account = {
			accountLinking: {
				enabled: true,
				disableImplicitLinking: true,
			},
		};
	}

	const emailDeliveryReady =
		Boolean(email?.resendApiKey?.trim() && email?.from?.trim()) ||
		allowInsecureLogging;
	const emailConfig = { ...(email ?? {}), allowInsecureLogging };
	const resolvedTurnstile = resolveTurnstileConfig(turnstile);
	const isHttpsBaseUrl = (() => {
		if (!trimmedBaseURL) return false;
		try {
			return new URL(trimmedBaseURL).protocol === "https:";
		} catch {
			return false;
		}
	})();
	const isProductionOrigin = isNonLoopbackHttpsOrigin(trimmedBaseURL);

	return betterAuth({
		database: drizzleAdapter(db, {
			provider: dialect === "postgres" ? "pg" : "sqlite",
			schema: authSchema,
		}),
		secret,
		trustedOrigins,
		rateLimit: {
			enabled: isProductionOrigin,
			window: 60,
			max: 100,
		},
		...oauth,
		emailAndPassword: {
			enabled: remoteAuth.allowLocalLogin,
			sendResetPassword: createResetPasswordSender({
				email,
				allowInsecureLogging,
			}),
		},
		emailVerification: {
			sendVerificationEmail: async ({ user, url }) => {
				await sendVerificationEmail({ to: user.email, url }, emailConfig);
			},
		},
		plugins: [
			...(remoteAuth.mode === "remote" && remoteAuth.remote
				? [
						genericOAuth({
							config: [
								{
									providerId: remoteAuth.remote.providerId,
									name: remoteAuth.remote.name,
									clientId: remoteAuth.remote.clientId,
									...(remoteAuth.remote.clientSecret
										? {
												clientSecret: remoteAuth.remote.clientSecret,
												authentication: "basic" as const,
											}
										: {}),
									discoveryUrl: remoteAuth.remote.discoveryUrl,
									scopes: [...remoteAuth.remote.scopes],
									pkce: true,
									requireIdTokenVerification: true,
								},
							],
						}) as BetterAuthPlugin,
					]
				: []),
			...(resolvedTurnstile.status === "enabled"
				? [
						captcha({
							provider: "cloudflare-turnstile",
							secretKey: resolvedTurnstile.secretKey,
							endpoints: [...TURNSTILE_PROTECTED_AUTH_ENDPOINTS],
							siteVerifyURLOverride: resolvedTurnstile.siteVerifyUrl,
						}),
					]
				: []),
			// The MCP feature owns the JWKS table. Keep JWT endpoints available
			// when installed, including when its OAuth endpoint is disabled.
			...("jwks" in authSchema ? [jwt()] : []),
			// At most one OAuth 2.1 / OIDC provider plugin may be registered:
			// `mcp()` already wraps `oauthProvider()`, so when both are enabled
			// we register a single unified `mcp()` plugin with merged scopes/DCR.
			...(mcp?.enabled
				? [
						mcpPlugin({
							resource: mcp.resource,
							loginPage: mcp.loginPage,
							consentPage: mcp.consentPage,
							scopes: oauthProvider?.enabled
								? mergeOauthScopes(mcp.scopes, oauthProvider.scopes)
								: [...mcp.scopes],
							...(mcp.dcrEnabled || oauthProvider?.dcrEnabled
								? {
										allowDynamicClientRegistration: true,
										allowUnauthenticatedClientRegistration: true,
									}
								: {}),
							clientPrivileges: isOauthAdmin,
							resourcePrivileges: isOauthAdmin,
							allowInsecureRedirectUri: allowLoopbackRedirectUri,
							// The oauth-provider return type is structurally a plugin but
							// its generic signature prevents better-auth's plugin-field
							// inference (admin role, etc.) from seeing the other plugins.
						}) as BetterAuthPlugin,
					]
				: oauthProvider?.enabled
					? [
							oauthProviderPlugin({
								loginPage: oauthProvider.loginPage,
								consentPage: oauthProvider.consentPage,
								scopes: [...oauthProvider.scopes],
								...(oauthProvider.dcrEnabled
									? {
											allowDynamicClientRegistration: true,
											allowUnauthenticatedClientRegistration: true,
										}
									: {}),
								clientPrivileges: isOauthAdmin,
								resourcePrivileges: isOauthAdmin,
								allowInsecureRedirectUri: allowLoopbackRedirectUri,
							}) as BetterAuthPlugin,
						]
					: []),
			admin({
				defaultRole: "user",
				adminRoles: ["admin"],
				ac,
				roles,
			}),
			...(remoteAuth.allowLocalLogin
				? [
						emailOTP({
							otpLength: 6,
							expiresIn: 300,
							// Existing accounts only: unknown addresses get a silent success
							// without an email, so this route cannot be used to enumerate
							// users or create accounts without a name.
							disableSignUp: true,
							sendVerificationOTP: async ({ email: recipient, otp, type }) => {
								await sendOtpEmail({ to: recipient, otp, type }, emailConfig, {
									expiresInSeconds: 300,
								});
							},
						}),
					]
				: []),
			organization({
				// Invitation ids are opaque UUIDs delivered out of band (the web
				// invite link), so acceptance is possession-based. Email-based
				// enumeration stays blocked because better-auth requires a
				// verified email for `list-user-invitations`.
				requireEmailVerificationOnInvitation: false,
				sendInvitationEmail: async (data) => {
					const webOrigin = (
						appWebUrl?.trim() ||
						trustedOrigins[0] ||
						"http://localhost:5173"
					).replace(/\/+$/, "");
					const url = `${webOrigin}/invite?id=${encodeURIComponent(data.id)}`;
					await sendInvitationEmail(
						{
							to: data.email,
							organizationName: data.organization.name,
							inviterName: data.inviter.user.name,
							role: data.role,
							url,
						},
						emailConfig,
					);
				},
				schema: {
					organization: {
						additionalFields: {
							frozen: {
								type: "boolean",
								fieldName: "frozen",
								required: true,
								defaultValue: false,
								input: false,
							},
						},
					},
				},
				organizationHooks: {
					afterCreateOrganization: async ({ organization: created, user }) => {
						await onOrganizationCreated?.(created.id);
						if (analytics?.enabled) {
							analytics.groupIdentify({
								groupType: "organization",
								groupKey: created.id,
								distinctId: user.id,
								properties: {
									...(posthogSendPii
										? { name: created.name, slug: created.slug }
										: {}),
									plan: "free",
								},
							});
							analytics.capture({
								distinctId: user.id,
								event: "organization.created",
								groups: { organization: created.id },
								includeRequestMeta: false,
								properties: { version: 1 },
							});
						}
					},
					afterAcceptInvitation: async ({ user, organization }) => {
						analytics?.capture({
							distinctId: user.id,
							event: "organization.joined",
							groups: { organization: organization.id },
							includeRequestMeta: false,
							properties: { version: 1 },
						});
					},
					afterCreateInvitation: async ({ invitation, inviter }) => {
						await onMemberAudit?.({
							orgId: invitation.organizationId,
							actorId: inviter.id,
							action: "member.invited",
							targetType: "invitation",
							targetId: invitation.id,
							after: { email: invitation.email, role: invitation.role },
						});
					},
					afterRemoveMember: async ({ member, user, organization }) => {
						await onMemberAudit?.({
							orgId: organization.id,
							actorId: null,
							action: "member.removed",
							targetType: "member",
							targetId: member.id,
							before: { userId: user.id, role: member.role },
						});
					},
					afterUpdateMemberRole: async ({
						member,
						previousRole,
						user,
						organization,
					}) => {
						await onMemberAudit?.({
							orgId: organization.id,
							actorId: null,
							action: "member.role_changed",
							targetType: "member",
							targetId: member.id,
							before: { userId: user.id, role: previousRole },
							after: { userId: user.id, role: member.role },
						});
					},
				},
			}),
		],
		databaseHooks: {
			user: {
				create: {
					// Promoting in a single conditional UPDATE keeps concurrent
					// first registrations from producing more than one admin.
					after: async (created, context = null) => {
						await policy.promoteFirstAdmin(created.id);
						if (context?.path.startsWith("/admin/")) return;
						if (analytics?.enabled) {
							analytics.identify({
								distinctId: created.id,
								...(posthogSendPii
									? {
											properties: {
												email: created.email,
												name: created.name,
											},
										}
									: {}),
								setOnce: {
									created_at:
										created.createdAt instanceof Date
											? created.createdAt.toISOString()
											: new Date().toISOString(),
								},
							});
							analytics.capture({
								distinctId: created.id,
								event: "user.signed_up",
								includeRequestMeta: false,
								properties: {
									version: 1,
									signup_source:
										context?.path === "/sign-up/email"
											? "email"
											: context?.path.includes("callback")
												? "oauth"
												: "unknown",
									email_verified: Boolean(created.emailVerified),
								},
							});
						}
					},
				},
			},
			session: {
				create: {
					after: async (session) => {
						if ("impersonatedBy" in session && session.impersonatedBy) return;
						if (analytics?.enabled) {
							analytics.capture({
								distinctId: session.userId,
								event: "user.signed_in",
								includeRequestMeta: false,
							});
						}
					},
				},
			},
		},
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				if (
					remoteAuth.mode === "remote" &&
					!remoteAuth.allowLocalLogin &&
					isLocalAuthPathDisabled(ctx.path)
				) {
					throw new APIError("FORBIDDEN", {
						message: LOCAL_AUTH_DISABLED_MESSAGE,
					});
				}
				if (
					resolvedTurnstile.status === "misconfigured" &&
					TURNSTILE_PROTECTED_PATH_SET.has(ctx.path)
				) {
					throw new APIError("SERVICE_UNAVAILABLE", {
						message: resolvedTurnstile.reason,
					});
				}
				if (EMAIL_DEPENDENT_PATHS.has(ctx.path) && !emailDeliveryReady) {
					throw new APIError("SERVICE_UNAVAILABLE", {
						message: "Email delivery is not configured.",
					});
				}
				if (
					ctx.path.startsWith("/admin/oauth2/") ||
					OAUTH_CLIENT_MANAGEMENT_PATHS.has(ctx.path)
				) {
					const session = await getSessionFromCtx(ctx);
					if (
						session &&
						!hasAdminRole((session.user as { role?: string }).role)
					) {
						throw new APIError("FORBIDDEN", {
							message: "You do not have permission to perform this action",
						});
					}
				}

				if (ctx.path === "/admin/revoke-user-session") {
					const session = await getSessionFromCtx(ctx);
					const sessionToken = (
						ctx.body as { sessionToken?: unknown } | undefined
					)?.sessionToken;
					if (
						session &&
						typeof sessionToken === "string" &&
						sessionToken.length > 0 &&
						typeof db.select === "function"
					) {
						const [targetSession] = await db
							.select({ userId: authSchema.session.userId })
							.from(authSchema.session)
							.where(eq(authSchema.session.token, sessionToken))
							.limit(1);
						if (targetSession?.userId) {
							try {
								await policy.assertAdminUserMutation(
									session.user.id,
									targetSession.userId,
									"revoke-sessions",
								);
							} catch (error) {
								rethrowAsAuthError(error);
							}
						}
					}
				}

				const adminAction =
					ADMIN_MUTATIONS[ctx.path as keyof typeof ADMIN_MUTATIONS];
				if (adminAction || ctx.path === "/admin/update-user") {
					const session = await getSessionFromCtx(ctx);
					const body = ctx.body as
						| {
								userId?: unknown;
								data?: { role?: unknown; banned?: unknown };
						  }
						| undefined;
					if (session && typeof body?.userId === "string") {
						try {
							if (ctx.path === "/admin/update-user") {
								if (body.data?.role !== undefined) {
									await policy.assertAdminUserMutation(
										session.user.id,
										body.userId,
										"set-role",
									);
								}
								if (body.data?.banned === true) {
									await policy.assertAdminUserMutation(
										session.user.id,
										body.userId,
										"ban-user",
									);
								}
							} else if (adminAction) {
								await policy.assertAdminUserMutation(
									session.user.id,
									body.userId,
									adminAction,
								);
							}
						} catch (error) {
							rethrowAsAuthError(error);
						}
					}
				}

				if (FROZEN_ORG_MUTATIONS.has(ctx.path)) {
					const session = await getSessionFromCtx(ctx);
					if (!session) return { context: ctx };
					const body =
						typeof ctx.body === "object" && ctx.body !== null
							? (ctx.body as {
									organizationId?: string;
									invitationId?: string;
									data?: { organizationId?: string };
								})
							: {};
					try {
						if (
							ctx.path === "/organization/accept-invitation" ||
							ctx.path === "/organization/reject-invitation" ||
							ctx.path === "/organization/cancel-invitation"
						) {
							// better-auth authorizes these by the invitation's own
							// organization, not by the client-supplied org id.
							await policy.assertInvitationNotFrozen(body.invitationId);
						} else {
							// update-team reads the target org from body.data.
							const orgId =
								(ctx.path === "/organization/update-team"
									? body.data?.organizationId
									: undefined) ??
								body.organizationId ??
								session.session.activeOrganizationId;
							if (orgId) await policy.assertOrgNotFrozen(orgId);
						}
					} catch (error) {
						rethrowAsAuthError(error);
					}
				}

				if (
					ctx.path !== "/organization/create" &&
					ctx.path !== "/organization/invite-member" &&
					ctx.path !== "/organization/accept-invitation"
				) {
					return { context: ctx };
				}
				const session = await getSessionFromCtx(ctx);
				if (!session) {
					return { context: ctx };
				}
				const body =
					typeof ctx.body === "object" && ctx.body !== null
						? (ctx.body as { organizationId?: string; invitationId?: string })
						: {};
				try {
					if (ctx.path === "/organization/create") {
						await policy.assertCanCreateOrganization(session.user.id);
					} else if (ctx.path === "/organization/accept-invitation") {
						await policy.assertCanAcceptInvitation(body.invitationId);
					} else {
						const orgId =
							body.organizationId ?? session.session.activeOrganizationId;
						if (orgId) await policy.assertCanInviteMember(orgId);
					}
				} catch (error) {
					if (
						error instanceof ApiError &&
						error.code === ApiErrorCode.PLAN_LIMIT_EXCEEDED
					) {
						// The machine code rides along so the web can translate the
						// quota error instead of pattern-matching the message.
						throw new APIError("FORBIDDEN", {
							message: error.message,
							code: error.code,
						});
					}
					throw error;
				}
				return { context: ctx };
			}),
		},
		advanced: {
			useSecureCookies: isHttpsBaseUrl,
			defaultCookieAttributes: {
				httpOnly: true,
				sameSite: "lax",
			},
			database: {
				joins: true,
			},
		},
	});
};

export type Auth = ReturnType<typeof createAuth>;

export type SessionData = NonNullable<
	Awaited<ReturnType<Auth["api"]["getSession"]>>
>;
