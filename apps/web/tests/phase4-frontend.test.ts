import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import en from "../src/i18n/locales/en";
import zh from "../src/i18n/locales/zh";
import { setUnauthorizedHandler, unwrap } from "../src/lib/api";
import { apiErrorMessage, codedError } from "../src/lib/errors";
import { formatDateTime, formatRelativeTime } from "../src/lib/format";
import { isHotkeyBlocked } from "../src/lib/hotkeys";
import {
	applyOptimisticPatches,
	optimisticPatch,
	rollbackOptimisticPatches,
} from "../src/lib/optimistic";
import {
	isLocalStorageArea,
	safeLocalStorageGet,
	safeLocalStorageRemove,
	safeLocalStorageSet,
} from "../src/lib/safe-storage";
import { safeExternalUrl, safeHttpUrl } from "../src/lib/safe-url";

test("safeLocalStorage helpers handle normal operations and storage SecurityError", () => {
	const store = new Map<string, string>();
	const fakeStorage = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, value);
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
	} as unknown as Storage;

	const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: { localStorage: fakeStorage },
	});
	try {
		assert.equal(safeLocalStorageSet("p4-test", "ok"), true);
		assert.equal(safeLocalStorageGet("p4-test"), "ok");
		assert.equal(isLocalStorageArea(fakeStorage), true);
		assert.equal(isLocalStorageArea(null), false);
		assert.equal(safeLocalStorageRemove("p4-test"), true);
		assert.equal(safeLocalStorageGet("p4-test"), null);

		Object.defineProperty(globalThis, "window", {
			configurable: true,
			value: {
				get localStorage() {
					throw new DOMException("blocked", "SecurityError");
				},
			},
		});
		assert.equal(safeLocalStorageGet("p4-test"), null);
		assert.equal(safeLocalStorageSet("p4-test", "fail"), false);
		assert.equal(safeLocalStorageRemove("p4-test"), false);
		assert.equal(isLocalStorageArea({} as Storage), false);
	} finally {
		if (prevWindow) {
			Object.defineProperty(globalThis, "window", prevWindow);
		} else {
			Reflect.deleteProperty(globalThis, "window");
		}
	}
});

test("safeExternalUrl and safeHttpUrl allow only safe destinations", () => {
	assert.equal(safeExternalUrl("/orgs/1/issues"), "/orgs/1/issues");
	assert.equal(
		safeExternalUrl("https://example.com/docs"),
		"https://example.com/docs",
	);
	assert.equal(
		safeExternalUrl("http://localhost:8787/cb"),
		"http://localhost:8787/cb",
	);
	for (const unsafe of [
		"",
		"   ",
		"javascript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"vbscript:msgbox(1)",
		"//evil.example/path",
		"/foo\\bar",
		"https://user:pass@example.com/",
		"https://example.com/\nfoo",
		null,
		undefined,
	]) {
		assert.equal(safeExternalUrl(unsafe), null, `expected null for ${unsafe}`);
	}
	assert.equal(safeHttpUrl("/relative/path"), null);
	assert.equal(
		safeHttpUrl("https://example.com/oauth/cb"),
		"https://example.com/oauth/cb",
	);
});

test("format helpers return empty string for invalid timestamps", () => {
	assert.equal(formatDateTime("not-a-date"), "");
	assert.equal(formatRelativeTime("not-a-date"), "");
	assert.equal(formatRelativeTime(new Date(Number.NaN)), "");
	assert.equal(formatDateTime(null), "");
	assert.equal(formatRelativeTime(undefined), "");
});

test("isHotkeyBlocked treats both dialog and alertdialog as blocking", () => {
	const prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
	let activeSelector: string | null = null;
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: {
			querySelector: (selector: string) => {
				assert.equal(selector, "[role='dialog'], [role='alertdialog']");
				return activeSelector ? {} : null;
			},
		},
	});
	try {
		assert.equal(isHotkeyBlocked(), false);
		activeSelector = "alertdialog";
		assert.equal(isHotkeyBlocked(), true);
		activeSelector = null;
		assert.equal(isHotkeyBlocked(), false);
	} finally {
		if (prevDocument) {
			Object.defineProperty(globalThis, "document", prevDocument);
		} else {
			Reflect.deleteProperty(globalThis, "document");
		}
	}
});

test("optimistic rollback removes uncached keys only when untouched by later writes", async () => {
	const client = new QueryClient();
	const key = ["p4-optimistic"];
	const first = await applyOptimisticPatches(client, [
		optimisticPatch<string>(key, () => "temp"),
	]);
	assert.equal(client.getQueryData(key), "temp");
	rollbackOptimisticPatches(client, first);
	assert.equal(client.getQueryData(key), undefined);

	const second = await applyOptimisticPatches(client, [
		optimisticPatch<string>(key, () => "first"),
	]);
	client.setQueryData(key, "later");
	rollbackOptimisticPatches(client, second);
	assert.equal(client.getQueryData(key), "later");

	const loadingKey = ["p4-optimistic-noop"];
	client.getQueryCache().build(client, { queryKey: loadingKey });
	assert.ok(client.getQueryState(loadingKey));
	const noopSnapshots = await applyOptimisticPatches(client, [
		optimisticPatch<string>(loadingKey, (old) => old),
	]);
	rollbackOptimisticPatches(client, noopSnapshots);
	assert.ok(client.getQueryState(loadingKey));
});

test("billing i18n keys and EXPORT_FAILED mapping stay aligned across en and zh", () => {
	for (const locale of [en, zh]) {
		assert.ok(locale.billing.perMonth.length > 0);
		assert.ok(locale.billing.perYear.length > 0);
		assert.ok(locale.billing.oneTime.length > 0);
		assert.ok(locale.billing.renewsOn.includes("{{date}}"));
		assert.ok(locale.billing.used.includes("{{used}}"));
		assert.ok(locale.errors.exportFailed.length > 0);
	}
	const t = ((key: string) => key) as never;
	assert.equal(
		apiErrorMessage(t, codedError("export failed", "EXPORT_FAILED")),
		"errors.exportFailed",
	);
});

test("unwrap deduplicates concurrent 401 notifications and ignores non-401 errors", async () => {
	let calls = 0;
	let release: (() => void) | undefined;
	setUnauthorizedHandler(async () => {
		calls += 1;
		await new Promise<void>((resolve) => {
			release = resolve;
		});
	});
	try {
		const res403 = Response.json(
			{ ok: false, error: { code: "FORBIDDEN", message: "nope" } },
			{ status: 403 },
		);
		await assert.rejects(unwrap(res403 as never), { code: "FORBIDDEN" });
		assert.equal(calls, 0);

		const resA = Response.json(
			{ ok: false, error: { code: "UNAUTHORIZED", message: "expired" } },
			{ status: 401 },
		);
		const resB = Response.json(
			{ ok: false, error: { code: "UNAUTHORIZED", message: "expired" } },
			{ status: 401 },
		);
		await Promise.all([
			assert.rejects(unwrap(resA as never), { code: "UNAUTHORIZED" }),
			assert.rejects(unwrap(resB as never), { code: "UNAUTHORIZED" }),
		]);
		await Promise.resolve();
		assert.equal(calls, 1);
		release?.();
	} finally {
		setUnauthorizedHandler(null);
	}
});
