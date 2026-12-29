import type { Document } from "@paplico/core/schema";
import { describe, expect, it, onTestFinished } from "vitest";
import { CustomElementRegistry } from "../../core/src/customElement/CustomElementRegistry";
import { loadTestDocument } from "../../core/src/testUtils/loadTestDocument";
import {
	createTestRenderer,
	expectVisualMatch,
	renderArtboardForTest,
} from "../../core/src/testUtils/visualRegression";
import { createScene3DElement } from "./createScene3DElement";
import { isScene3DElement } from "./scene3dData";
import type { Scene3DElement, Scene3DElementData } from "./schema";

describe("3D scenes on a canvas", () => {
	// The scene of the test document is a flat view that exports show.
	it.each([
		"flat",
		"lineart",
	] as const)("should draw the scene of the test document as a %s view", async (displayMode) => {
		const { renderer } = await createRendererWithScenes();
		const doc = withSceneData(await loadTestDocument(), { displayMode });
		const artboard = doc.artboards.find(({ name }) => name === "3D Scene")!;

		const texture = await renderArtboardForTest(renderer, artboard, doc, 1);

		await expectVisualMatch(
			renderer,
			texture,
			texture.width,
			texture.height,
			`testdoc-3dscene-${displayMode}-artboard`,
			{ threshold: 0.1, maxDiffPercentage: 0.1 },
		);
		texture.destroy();
	});
});

async function createRendererWithScenes() {
	const { renderer } = await createTestRenderer();
	const registry = new CustomElementRegistry(
		() => {},
		() => {},
	);
	registry.register(createScene3DElement());
	renderer.callbacks.customElementPictures = registry;
	onTestFinished(() => {
		registry.unregister("paplico/scene3d");
	});
	return { renderer };
}

function withSceneData(
	doc: Document,
	data: Partial<Scene3DElementData>,
): Document {
	const scenes = Object.values(doc.objects).filter(isScene3DElement);
	expect(scenes).not.toHaveLength(0);
	return {
		...doc,
		objects: {
			...doc.objects,
			...Object.fromEntries(
				scenes.map((scene): [string, Scene3DElement] => [
					scene.id,
					{ ...scene, data: { ...scene.data, ...data } },
				]),
			),
		},
	};
}
