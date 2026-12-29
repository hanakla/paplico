import {
	type CustomElement,
	type CustomElementDefinition,
	defineCustomElement,
} from "@paplico/core/custom-element";
import { notifyEditorViewLanded } from "./editorView";
import { Scene3DPictures } from "./Scene3DPictures";
import { Scene3DTool } from "./Scene3DTool";
import {
	parseScene3DElementData,
	type Scene3DPictureData,
} from "./scene3dData";
import { SCENE3D_TYPE } from "./schema";

/** The custom element that shows 3D scenes. Pass it to `Paplico.create` as one
 *  of `customElements`. */
export function createScene3DElement(): CustomElementDefinition<Scene3DPictureData> {
	return defineCustomElement({
		type: SCENE3D_TYPE,
		parseData: parseScene3DElementData,
		tool: Scene3DTool,
		setup() {
			const listeners = new Set<() => void>();
			const pictures = new Scene3DPictures((element: CustomElement | null) => {
				// An editor view is not part of the document, so its tool shows it.
				if (element && notifyEditorViewLanded(element)) return;
				for (const listener of listeners) listener();
			});
			return {
				resolve: (context) => pictures.resolve(context),
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				prepareForExport: (context) => pictures.prepareForExport(context),
				releaseElement: (elementId) => pictures.release(elementId),
				destroy: () => pictures.destroy(),
			};
		},
	});
}
