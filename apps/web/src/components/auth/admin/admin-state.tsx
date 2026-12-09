"use client";

export function AdminState({
	action,
	description,
	icon,
	title,
}: {
	action?: React.ReactNode;
	description: string;
	icon: React.ReactNode;
	title: string;
}) {
	return (
		<div className="flex min-h-64 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-8 text-center">
			<span className="text-muted-foreground [&>svg]:size-8">{icon}</span>
			<div className="flex flex-col gap-1">
				<h2 className="font-medium">{title}</h2>
				<p className="max-w-md text-sm text-muted-foreground">{description}</p>
			</div>
			{action}
		</div>
	);
}

export const skeletonRowIds = [
	"admin-row-1",
	"admin-row-2",
	"admin-row-3",
	"admin-row-4",
	"admin-row-5",
];
