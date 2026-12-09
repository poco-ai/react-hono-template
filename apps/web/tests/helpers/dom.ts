const DOM_GLOBALS = [
	"window",
	"document",
	"navigator",
	"HTMLElement",
	"Element",
	"Node",
	"Event",
	"KeyboardEvent",
	"MutationObserver",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"getComputedStyle",
] as const;

type Dom = Awaited<ReturnType<typeof createDom>>;

export async function createDom() {
	const { Window } = await import("happy-dom");
	const window = new Window({ url: "http://localhost/" });
	const saved = new Map<string, PropertyDescriptor | undefined>();
	for (const key of DOM_GLOBALS) {
		saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, {
			configurable: true,
			value: (window as unknown as Record<string, unknown>)[key],
		});
	}
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	return { window, saved };
}

export async function restoreDom({ window, saved }: Dom) {
	for (const [key, descriptor] of saved) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else Reflect.deleteProperty(globalThis, key);
	}
	Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
	await window.happyDOM.close();
}
