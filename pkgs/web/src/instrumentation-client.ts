import * as Sentry from "@sentry/nextjs";
import { maskFilePathsDeep } from "@/utils/maskFilePaths";
import { IS_TAURI_ENV } from "@/utils/platform";

Sentry.init({
	dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
	// Desktop errors carry local file paths, so the desktop build reports nothing.
	enabled: process.env.NODE_ENV === "production" && !IS_TAURI_ENV,
	tracesSampleRate: 0.1,
	replaysOnErrorSampleRate: 1.0,
	replaysSessionSampleRate: 0,
	beforeSend: maskFilePathsDeep,
	integrations: [
		Sentry.replayIntegration({
			maskAllText: true,
			maskAllInputs: true,
			blockAllMedia: true,
			beforeAddRecordingEvent: maskFilePathsDeep,
		}),
	],
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
