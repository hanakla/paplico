import appIcon from "../../../../../../assets/AppIcon.svg";

/**
 * Frame shared by the pages the desktop app opens in the system browser to
 * sign in: the app's mark and name above whatever the page reports.
 */
export default function DesktopAuthLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<main className="flex min-h-dvh flex-col items-center justify-center gap-8 bg-background p-6 text-foreground">
			<div className="flex flex-col items-center gap-3">
				<img src={appIcon.src} alt="" className="size-20" />
				<h1 className="text-2xl font-semibold">Paplico</h1>
			</div>
			{children}
		</main>
	);
}
