import type { CaptchaRenderProps } from "@better-auth-ui/react/plugins/captcha";
import { createContext, useContext, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@/components/theme-provider";

const TURNSTILE_SCRIPT_SRC =
	"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileTheme = "light" | "dark" | "auto";

type TurnstileRenderOptions = {
	sitekey: string;
	theme?: TurnstileTheme;
	language?: string;
	callback?: (token: string) => void;
	"expired-callback"?: () => void;
	"error-callback"?: () => void;
};

type TurnstileApi = {
	render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
	reset: (widgetId?: string) => void;
	remove: (widgetId: string) => void;
};

declare global {
	interface Window {
		turnstile?: TurnstileApi;
	}
}

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstileApi(): Promise<TurnstileApi> {
	if (typeof window === "undefined") {
		return Promise.reject(
			new Error("Turnstile requires a browser environment"),
		);
	}
	if (window.turnstile) {
		return Promise.resolve(window.turnstile);
	}
	if (turnstileScriptPromise) {
		return turnstileScriptPromise;
	}

	turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
		const existing = document.querySelector<HTMLScriptElement>(
			`script[src^="${TURNSTILE_SCRIPT_SRC}"]`,
		);
		const onLoad = () => {
			if (window.turnstile) {
				resolve(window.turnstile);
			} else {
				turnstileScriptPromise = null;
				reject(new Error("Turnstile loaded without window.turnstile"));
			}
		};
		const onError = () => {
			turnstileScriptPromise = null;
			reject(new Error("Failed to load Cloudflare Turnstile script"));
		};

		if (existing) {
			existing.addEventListener("load", onLoad, { once: true });
			existing.addEventListener("error", onError, { once: true });
			return;
		}

		const script = document.createElement("script");
		script.src = TURNSTILE_SCRIPT_SRC;
		script.async = true;
		script.defer = true;
		script.addEventListener("load", onLoad, { once: true });
		script.addEventListener("error", onError, { once: true });
		document.head.appendChild(script);
	});

	return turnstileScriptPromise;
}

export type TurnstileWidgetProps = {
	siteKey: string;
	onVerify: (token: string) => void;
	onExpireOrError?: () => void;
	onResetReady?: (reset: (() => void) | null) => void;
	className?: string;
};

/**
 * Zero-dependency Cloudflare Turnstile widget.
 * Lazily loads `challenges.cloudflare.com/turnstile/v0/api.js` on mount and
 * stays synchronized with the app's light/dark theme and EN/ZH locale.
 */
export function TurnstileWidget({
	siteKey,
	onVerify,
	onExpireOrError,
	onResetReady,
	className,
}: TurnstileWidgetProps) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const widgetIdRef = useRef<string | null>(null);
	const { theme } = useTheme();
	const { i18n } = useTranslation();

	const callbacksRef = useRef({ onVerify, onExpireOrError, onResetReady });
	callbacksRef.current = { onVerify, onExpireOrError, onResetReady };

	const turnstileTheme: TurnstileTheme = theme === "system" ? "auto" : theme;
	const language = i18n.language.toLowerCase().startsWith("zh")
		? "zh-cn"
		: "en";

	useEffect(() => {
		let cancelled = false;

		const mount = async () => {
			try {
				const api = await loadTurnstileApi();
				if (cancelled || !containerRef.current) return;

				const widgetId = api.render(containerRef.current, {
					sitekey: siteKey,
					theme: turnstileTheme,
					language,
					callback: (token) => {
						callbacksRef.current.onVerify(token);
					},
					"expired-callback": () => {
						callbacksRef.current.onExpireOrError?.();
					},
					"error-callback": () => {
						callbacksRef.current.onExpireOrError?.();
					},
				});

				widgetIdRef.current = widgetId;
				callbacksRef.current.onResetReady?.(() => {
					if (widgetIdRef.current && window.turnstile) {
						window.turnstile.reset(widgetIdRef.current);
					}
				});
			} catch {
				callbacksRef.current.onExpireOrError?.();
			}
		};

		void mount();

		return () => {
			cancelled = true;
			callbacksRef.current.onResetReady?.(null);
			callbacksRef.current.onExpireOrError?.();
			if (widgetIdRef.current && window.turnstile) {
				window.turnstile.remove(widgetIdRef.current);
				widgetIdRef.current = null;
			}
		};
	}, [siteKey, turnstileTheme, language]);

	return <div ref={containerRef} className={className} />;
}

export const TurnstileSiteKeyContext = createContext<string | null>(null);

/**
 * Adapts `TurnstileWidget` to `@better-auth-ui/react`'s `captchaPlugin` render prop
 * using the site key provided by `TurnstileSiteKeyContext`.
 */
export function BetterAuthTurnstile({
	setToken,
	clearToken,
	setReset,
}: CaptchaRenderProps) {
	const siteKey = useContext(TurnstileSiteKeyContext);
	if (!siteKey) return null;
	return (
		<TurnstileWidget
			siteKey={siteKey}
			onVerify={setToken}
			onExpireOrError={clearToken}
			onResetReady={setReset}
		/>
	);
}
