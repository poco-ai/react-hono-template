import { enUS } from "@better-auth-ui/locales/en-US";
import { captchaPlugin } from "@better-auth-ui/react/plugins/captcha";
import type { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	type ErrorComponentProps,
	Link,
	type LinkProps,
	Outlet,
	useNavigate,
	useRouteContext,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { Toaster } from "@workspace/ui/components/sonner";
import {
	type ComponentPropsWithoutRef,
	type ReactNode,
	useEffect,
	useMemo,
} from "react";
import { useTranslation } from "react-i18next";
import { AuthProvider } from "@/components/auth/auth-provider";
import { NotFoundState } from "@/components/not-found-state";
import { useTheme } from "@/components/theme-provider";
import {
	BetterAuthTurnstile,
	TurnstileSiteKeyContext,
} from "@/components/turnstile-widget";
import {
	captchaConfigQuery,
	oauthProvidersQuery,
	useRefreshSessionOnUserUpdate,
} from "@/features/auth/data";
import { mediaActions } from "@/features/public-registry";
import { adminFlowLocalization } from "@/lib/auth/admin-localization";
import { adminPlugin } from "@/lib/auth/admin-plugin";
import {
	accountSettingsLocalization,
	authErrorsLocalization,
	authFlowLocalization,
	emailOtpFlowLocalization,
	organizationFlowLocalization,
} from "@/lib/auth/auth-localization";
// Side-effect type import: the shadcn `AuthPlugin` augmentation must be part
// of the app program, not only of the test project.
import type {} from "@/lib/auth/auth-plugin";
import { emailOtpPlugin } from "@/lib/auth/email-otp-plugin";
import { organizationPlugin } from "@/lib/auth/organization-plugin";
import {
	RemoteAuthContext,
	resolveRemoteAuthState,
} from "@/lib/auth/remote-auth";
import { resolveSafeRedirect } from "@/lib/auth/safe-redirect";
import { themePlugin } from "@/lib/auth/theme-plugin";
import { authClient } from "@/lib/auth-client";

export interface RouterContext {
	queryClient: QueryClient;
}

function NotFound() {
	const { t } = useTranslation();
	return (
		<NotFoundState
			fullscreen
			title={t("notFound.title")}
			action={
				<Link
					to="/"
					className={buttonVariants({ variant: "outline", size: "sm" })}
				>
					{t("notFound.backHome")}
				</Link>
			}
		/>
	);
}

function RootError({ error, reset }: ErrorComponentProps) {
	const { t } = useTranslation();
	const router = useRouter();

	useEffect(() => {
		if (import.meta.env.DEV) {
			console.error(error);
		}
	}, [error]);

	return (
		<NotFoundState
			fullscreen
			title={t("error.title")}
			description={t("error.description")}
			action={
				<div className="flex items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						onClick={() => {
							router.invalidate();
							reset();
						}}
					>
						{t("error.retry")}
					</Button>
					<Link
						to="/"
						className={buttonVariants({ variant: "outline", size: "sm" })}
					>
						{t("notFound.backHome")}
					</Link>
				</div>
			}
		/>
	);
}

type AuthHref = {
	to: string;
	search?: Record<string, string>;
	hash?: string;
};

// Better Auth UI passes a string `href`. TanStack's `to` is the registered
// route union, so the runtime path is asserted at the router boundary.
type AppTo = LinkProps["to"];
type AppSearch = LinkProps["search"];

function parseAuthHref(href: string): AuthHref {
	const url = new URL(href, "http://localhost");
	const search: Record<string, string> = {};
	for (const [key, value] of url.searchParams) {
		search[key] = value;
	}
	return {
		to: url.pathname,
		...(Object.keys(search).length > 0 ? { search } : {}),
		...(url.hash ? { hash: url.hash.slice(1) } : {}),
	};
}

function AuthLink({
	href,
	children,
	...props
}: {
	href: string;
	className?: string;
	children?: ReactNode;
} & Pick<
	ComponentPropsWithoutRef<"a">,
	"aria-disabled" | "tabIndex" | "onClick"
>) {
	const location = parseAuthHref(href);
	return (
		<Link
			{...props}
			to={location.to as AppTo}
			search={location.search as AppSearch}
			hash={location.hash}
		>
			{children}
		</Link>
	);
}

function useAuthTheme() {
	const { theme, setTheme } = useTheme();
	return {
		theme,
		themes: ["system", "light", "dark"],
		setTheme: (value: string) => {
			if (value === "system" || value === "light" || value === "dark")
				setTheme(value);
		},
	};
}

function RootComponent() {
	const { theme } = useTheme();
	const { t, i18n } = useTranslation();
	const { queryClient } = useRouteContext({ from: "__root__" });
	const navigate = useNavigate();
	const redirectParam = useRouterState({
		select: (state) => {
			const search = new URLSearchParams(state.location.searchStr);
			// App links use `redirect`; Better Auth UI Links append `redirectTo`.
			return search.get("redirect") ?? search.get("redirectTo");
		},
	});
	const redirectTo = useMemo(
		() => resolveSafeRedirect(redirectParam),
		[redirectParam],
	);
	const { data: oauth, isPending: isOauthPending } = useQuery(
		oauthProvidersQuery(),
	);
	const { data: captcha } = useQuery(captchaConfigQuery());
	const remoteAuth = useMemo(
		() => resolveRemoteAuthState(oauth, isOauthPending),
		[oauth, isOauthPending],
	);
	const socialProviders = useMemo(
		() => oauth?.providers ?? [],
		[oauth?.providers],
	);
	const turnstileSiteKey = captcha?.enabled ? captcha.siteKey : null;
	const plugins = useMemo(
		() => [
			...(turnstileSiteKey
				? [
						captchaPlugin({
							render: BetterAuthTurnstile,
						}),
					]
				: []),
			adminPlugin({
				roles: ["user", "admin"],
				defaultRole: "user",
				allowMultipleRoles: false,
				pageSize: 10,
			}),
			emailOtpPlugin({
				otpLength: 6,
				disableSignUp: true,
				localization: emailOtpFlowLocalization(t),
			}),
			themePlugin({ useTheme: useAuthTheme }),
			organizationPlugin({
				organizationMedia: mediaActions,
				slugPrefix: "",
				allowMultipleRoles: false,
				logo: {
					enabled: true,
					size: 256,
					extension: "webp",
				},
			}),
		],
		[t, turnstileSiteKey],
	);
	const locale = useMemo(() => {
		const auth = {
			...enUS.localization.auth,
			...authFlowLocalization(t),
		};
		return {
			...enUS,
			languageTag: i18n.language.toLowerCase().startsWith("zh")
				? "zh-CN"
				: enUS.languageTag,
			localization: {
				...enUS.localization,
				auth,
				errors: {
					...enUS.localization.errors,
					...authErrorsLocalization(t),
				},
				settings: {
					...enUS.localization.settings,
					...accountSettingsLocalization(t),
				},
			},
			plugins: {
				...enUS.plugins,
				admin: adminFlowLocalization(t),
				theme: {
					appearance: t("securityUi.appearance"),
					theme: t("theme.toggle"),
					system: t("theme.system"),
					light: t("theme.light"),
					dark: t("theme.dark"),
				},
				organization: {
					...enUS.plugins.organization,
					...organizationFlowLocalization(t),
				},
			},
		};
	}, [i18n.language, t]);
	useRefreshSessionOnUserUpdate();

	return (
		<RemoteAuthContext.Provider value={remoteAuth}>
			<TurnstileSiteKeyContext.Provider value={turnstileSiteKey}>
				<AuthProvider
					authClient={authClient}
					baseURL={window.location.origin}
					queryClient={queryClient}
					navigate={(options) => {
						const location = parseAuthHref(resolveSafeRedirect(options.to));
						void navigate({
							to: location.to as AppTo,
							search: location.search as AppSearch,
							hash: location.hash,
							replace: options.replace,
						});
					}}
					Link={AuthLink}
					redirectTo={redirectTo}
					avatar={{
						enabled: true,
						size: 256,
						extension: "webp",
						upload: mediaActions.uploadAvatar,
						delete: mediaActions.deleteAvatar,
					}}
					emailAndPassword={{
						enabled: remoteAuth.allowLocalLogin,
						requireEmailVerification: false,
					}}
					socialProviders={socialProviders}
					basePaths={{
						auth: "",
						settings: "",
					}}
					viewPaths={{
						auth: {
							signIn: "login",
							signUp: "register",
							forgotPassword: "forgot-password",
							resetPassword: "reset-password",
							resetLinkSent: "reset-link-sent",
							emailOtp: "email-otp",
							verifyEmail: "verify-email",
						},
					}}
					plugins={plugins}
					locale={locale}
				>
					<Toaster theme={theme} />
					<Outlet />
				</AuthProvider>
			</TurnstileSiteKeyContext.Provider>
		</RemoteAuthContext.Provider>
	);
}

export const Route = createRootRouteWithContext<RouterContext>()({
	component: RootComponent,
	notFoundComponent: NotFound,
	errorComponent: RootError,
});
