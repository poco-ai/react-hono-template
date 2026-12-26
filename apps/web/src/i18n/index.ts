import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { safeLocalStorageGet, safeLocalStorageSet } from "@/lib/safe-storage";
import en from "./locales/en";
import zh from "./locales/zh";

export const SUPPORTED_LANGUAGES = ["en", "zh"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

export const LANGUAGE_STORAGE_KEY = "lang";

function detectLanguage(): Language {
	const stored = safeLocalStorageGet(LANGUAGE_STORAGE_KEY);
	if (stored && (SUPPORTED_LANGUAGES as readonly string[]).includes(stored)) {
		return stored as Language;
	}
	return typeof navigator !== "undefined" &&
		navigator.language.toLowerCase().startsWith("zh")
		? "zh"
		: "en";
}

const initialLanguage = detectLanguage();
if (typeof document !== "undefined") {
	document.documentElement.lang = initialLanguage;
}

export const i18n = i18next.createInstance();

void i18n.use(initReactI18next).init({
	resources: {
		en: { translation: en },
		zh: { translation: zh },
	},
	lng: initialLanguage,
	fallbackLng: "en",
	interpolation: { escapeValue: false },
});

export function changeLanguage(language: Language) {
	void i18n.changeLanguage(language);
	safeLocalStorageSet(LANGUAGE_STORAGE_KEY, language);
	if (typeof document !== "undefined") {
		document.documentElement.lang = language;
	}
}

declare module "i18next" {
	interface CustomTypeOptions {
		defaultNS: "translation";
		resources: {
			translation: typeof en;
		};
	}
}
