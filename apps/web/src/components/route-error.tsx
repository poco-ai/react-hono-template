import {
	type ErrorComponentProps,
	Link,
	useRouter,
} from "@tanstack/react-router";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { Spinner } from "@workspace/ui/components/spinner";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { NotFoundState } from "@/components/not-found-state";

export function RouteError({
	error,
	reset,
	fullscreen = false,
}: ErrorComponentProps & { fullscreen?: boolean }) {
	const { t } = useTranslation();
	const router = useRouter();

	useEffect(() => {
		if (import.meta.env.DEV) {
			console.error(error);
		}
	}, [error]);

	return (
		<NotFoundState
			fullscreen={fullscreen}
			title={t("error.title")}
			description={t("error.description")}
			action={
				<div className="flex items-center gap-2">
					<Button
						variant="outline"
						size="sm"
						onClick={() => {
							void router.invalidate();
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

export function RoutePending({ fullscreen = false }: { fullscreen?: boolean }) {
	return (
		<div
			className={
				fullscreen
					? "flex min-h-svh items-center justify-center"
					: "flex min-h-64 items-center justify-center py-12"
			}
		>
			<Spinner className="text-muted-foreground size-6" />
		</div>
	);
}
