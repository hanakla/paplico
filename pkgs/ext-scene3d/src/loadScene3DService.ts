import type { Scene3DServiceApi } from "./types";

let servicePromise: Promise<Scene3DServiceApi> | null = null;
let serviceInstance: Scene3DServiceApi | null = null;

/**
 * Load the runtime built on three.js, one for the whole page. This is the only
 * import of the modules that use three.js, so an app loads it with the first
 * 3D scene. A load that failed is tried again by the next call.
 */
export function loadScene3DService(): Promise<Scene3DServiceApi> {
	servicePromise ??= import("./Scene3DService").then(
		({ Scene3DService }) => {
			serviceInstance = new Scene3DService();
			return serviceInstance;
		},
		(error) => {
			servicePromise = null;
			throw error;
		},
	);
	return servicePromise;
}

/** Null until `loadScene3DService` has resolved. */
export function getScene3DServiceSync(): Scene3DServiceApi | null {
	return serviceInstance;
}
