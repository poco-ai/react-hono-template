import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@workspace/ui/globals.css";
// Installs the zod error map before any form schema runs; must load with i18n.
import "@/lib/zod-i18n";
import { ThemeProvider } from "@/components/theme-provider.tsx";
import { loadAppSession } from "@/features/auth/data";
import { sessionKey } from "@/features/keys";
import { setUnauthorizedHandler } from "@/lib/api";
import { resolveSafeRedirect } from "@/lib/auth/safe-redirect";
import { isAbortError, isClientError } from "@/lib/errors";
import { HOTKEY_DEFAULTS } from "@/lib/hotkeys";
import { createAppRouter } from "./router.tsx";
import "./i18n";

const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			retry: (failureCount, error) =>
				!isAbortError(error) && !isClientError(error) && failureCount < 3,
		},
	},
});
const router = createAppRouter(queryClient);

setUnauthorizedHandler(async () => {
	const isProtected = router.state.matches.some(
		(match) => match.routeId === "/_auth",
	);
	if (!isProtected) return;
	const redirect = resolveSafeRedirect(router.state.location.href);
	await queryClient.invalidateQueries({
		queryKey: sessionKey(),
		exact: true,
	});
	let session: Awaited<ReturnType<typeof loadAppSession>>;
	try {
		session = await loadAppSession(queryClient);
	} catch {
		// Transient 5xx/network failures are not confirmed sign-outs.
		return;
	}
	if (session) return;
	queryClient.clear();
	await router.navigate({
		to: "/login",
		search: { redirect },
		replace: true,
	});
});

const rootElement = document.getElementById("root");

if (rootElement) {
	createRoot(rootElement).render(
		<StrictMode>
			<HotkeysProvider defaultOptions={HOTKEY_DEFAULTS}>
				<ThemeProvider>
					<QueryClientProvider client={queryClient}>
						<RouterProvider router={router} />
					</QueryClientProvider>
				</ThemeProvider>
			</HotkeysProvider>
		</StrictMode>,
	);
}
