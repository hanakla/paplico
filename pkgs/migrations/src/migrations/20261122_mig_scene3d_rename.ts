import { LEGACY_SCENE3D_TYPE } from "@paplico/core/io";
import type { Migration } from "../migrations";

/**
 * Renames the stored `type` of 3D scene elements to "scene3d". The scene
 * definitions are renamed where they are read, because they sit outside
 * `Document.objects`: the papf reader and the Yjs extraction both take
 * LEGACY_SCENES3D_KEY for `scenes3d`.
 */
export const migScene3DRename: Migration = {
	version: 20261122,
	migrate(doc): void {
		for (const element of Object.values(doc.objects)) {
			const stored: { type: string } = element;
			if (stored.type === LEGACY_SCENE3D_TYPE) stored.type = "scene3d";
		}
	},
};
