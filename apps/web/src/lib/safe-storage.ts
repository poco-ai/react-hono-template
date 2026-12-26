function getLocalStorage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

export function safeLocalStorageGet(key: string): string | null {
	try {
		return getLocalStorage()?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

export function safeLocalStorageSet(key: string, value: string): boolean {
	try {
		const storage = getLocalStorage();
		if (!storage) return false;
		storage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}

export function safeLocalStorageRemove(key: string): boolean {
	try {
		const storage = getLocalStorage();
		if (!storage) return false;
		storage.removeItem(key);
		return true;
	} catch {
		return false;
	}
}

export function isLocalStorageArea(storageArea: Storage | null): boolean {
	if (!storageArea) return false;
	try {
		return storageArea === window.localStorage;
	} catch {
		return false;
	}
}
