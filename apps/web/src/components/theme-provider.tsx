import { useHotkey } from "@tanstack/react-hotkeys";
import * as React from "react";
import { APP_HOTKEYS, isHotkeyBlocked } from "@/lib/hotkeys";
import {
	isLocalStorageArea,
	safeLocalStorageGet,
	safeLocalStorageSet,
} from "@/lib/safe-storage";

export type Theme = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

type ThemeProviderProps = {
	children: React.ReactNode;
	defaultTheme?: Theme;
	storageKey?: string;
	disableTransitionOnChange?: boolean;
};

type ThemeProviderState = {
	theme: Theme;
	resolvedTheme: ResolvedTheme;
	setTheme: (theme: Theme) => void;
};

const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)";
const THEME_VALUES: Theme[] = ["dark", "light", "system"];

const ThemeProviderContext = React.createContext<
	ThemeProviderState | undefined
>(undefined);

function isTheme(value: string | null): value is Theme {
	if (value === null) {
		return false;
	}

	return THEME_VALUES.includes(value as Theme);
}

function getSystemTheme(): ResolvedTheme {
	if (window.matchMedia(COLOR_SCHEME_QUERY).matches) {
		return "dark";
	}

	return "light";
}

function disableTransitionsTemporarily() {
	const style = document.createElement("style");
	style.appendChild(
		document.createTextNode(
			"*,*::before,*::after{-webkit-transition:none!important;transition:none!important}",
		),
	);
	document.head.appendChild(style);

	return () => {
		window.getComputedStyle(document.body);
		requestAnimationFrame(() => {
			requestAnimationFrame(() => {
				style.remove();
			});
		});
	};
}

export function ThemeProvider({
	children,
	defaultTheme = "system",
	storageKey = "theme",
	disableTransitionOnChange = true,
	...props
}: ThemeProviderProps) {
	const [theme, setThemeState] = React.useState<Theme>(() => {
		const storedTheme = safeLocalStorageGet(storageKey);
		if (isTheme(storedTheme)) {
			return storedTheme;
		}

		return defaultTheme;
	});
	const [systemTheme, setSystemTheme] = React.useState<ResolvedTheme>(() =>
		getSystemTheme(),
	);

	const resolvedTheme: ResolvedTheme = theme === "system" ? systemTheme : theme;

	const setTheme = React.useCallback(
		(nextTheme: Theme) => {
			safeLocalStorageSet(storageKey, nextTheme);
			setThemeState(nextTheme);
		},
		[storageKey],
	);

	const applyTheme = React.useCallback(
		(nextResolvedTheme: ResolvedTheme) => {
			const root = document.documentElement;
			const restoreTransitions = disableTransitionOnChange
				? disableTransitionsTemporarily()
				: null;

			root.classList.remove("light", "dark");
			root.classList.add(nextResolvedTheme);

			if (restoreTransitions) {
				restoreTransitions();
			}
		},
		[disableTransitionOnChange],
	);

	React.useEffect(() => {
		applyTheme(resolvedTheme);
	}, [resolvedTheme, applyTheme]);

	React.useEffect(() => {
		if (theme !== "system") {
			return undefined;
		}

		const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY);
		const handleChange = () => {
			setSystemTheme(getSystemTheme());
		};

		setSystemTheme(getSystemTheme());
		mediaQuery.addEventListener("change", handleChange);

		return () => {
			mediaQuery.removeEventListener("change", handleChange);
		};
	}, [theme]);

	const toggleTheme = React.useCallback(() => {
		setThemeState((currentTheme) => {
			const nextTheme =
				currentTheme === "dark"
					? "light"
					: currentTheme === "light"
						? "dark"
						: getSystemTheme() === "dark"
							? "light"
							: "dark";

			safeLocalStorageSet(storageKey, nextTheme);
			return nextTheme;
		});
	}, [storageKey]);

	useHotkey(APP_HOTKEYS.toggleTheme.hotkey, () => {
		if (isHotkeyBlocked()) return;
		toggleTheme();
	});

	React.useEffect(() => {
		const handleStorageChange = (event: StorageEvent) => {
			if (!isLocalStorageArea(event.storageArea)) {
				return;
			}

			if (event.key !== storageKey) {
				return;
			}

			if (isTheme(event.newValue)) {
				setThemeState(event.newValue);
				return;
			}

			setThemeState(defaultTheme);
		};

		window.addEventListener("storage", handleStorageChange);

		return () => {
			window.removeEventListener("storage", handleStorageChange);
		};
	}, [defaultTheme, storageKey]);

	const value = React.useMemo(
		() => ({
			theme,
			resolvedTheme,
			setTheme,
		}),
		[theme, resolvedTheme, setTheme],
	);

	return (
		<ThemeProviderContext.Provider {...props} value={value}>
			{children}
		</ThemeProviderContext.Provider>
	);
}

export const useTheme = () => {
	const context = React.useContext(ThemeProviderContext);

	if (context === undefined) {
		throw new Error("useTheme must be used within a ThemeProvider");
	}

	return context;
};
