import { useEffect } from "react";

/** Warns the user before closing or reloading the tab with unsaved edits. */
export function useUnsavedChangesGuard(dirty: boolean) {
	useEffect(() => {
		if (!dirty || typeof window === "undefined") {
			return;
		}
		const handleBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", handleBeforeUnload);
		return () => window.removeEventListener("beforeunload", handleBeforeUnload);
	}, [dirty]);
}
