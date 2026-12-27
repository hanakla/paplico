import { createRendererState, type Paplico } from "@paplico/core";
import { createDefaultLayer, createImageObject } from "@paplico/core/document";
import type { EmbeddedFile } from "@paplico/core/schema";
import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PaplicoProvider } from "@/contexts/PaplicoContext";
import { AssetPanel } from "@/organisms/AssetPanel";

describe("AssetPanel", () => {
	it("should show the new name of a file that was replaced", async () => {
		const { view, state } = renderPanel();
		expect(view.queryByText("used.png")).not.toBeNull();

		await act(async () => {
			state.document.resources.used = {
				...file("used"),
				name: "replaced.png",
			};
		});

		expect(view.queryByText("used.png")).toBeNull();
		expect(view.queryByText("replaced.png")).not.toBeNull();
	});

	it("should mark the row of the selected image", async () => {
		const { view, state } = renderPanel();
		const row = view.getByText("used.png").closest("li");
		expect(row?.hasAttribute("data-selected")).toBe(false);

		await act(async () => {
			state.selectedElementIds = ["image"];
		});

		expect(row?.hasAttribute("data-selected")).toBe(true);
	});

	it("should offer to remove unused files that the document gained before the menu opened", async () => {
		const { view, state } = renderPanel();
		const openMenu = () => {
			const [trigger] = view.getAllByRole("button", { name: /more/i });
			fireEvent.click(trigger);
			return view.getByRole("menuitem", { name: /unused/i });
		};
		expect(openMenu().hasAttribute("data-disabled")).toBe(true);
		fireEvent.keyDown(openMenu(), { key: "Escape" });

		await act(async () => {
			state.document.resources.unused = file("unused");
		});

		expect(openMenu().hasAttribute("data-disabled")).toBe(false);
	});
});

/** A panel over a document whose one image shows the file `used`. */
function renderPanel() {
	const state = createRendererState();
	const image = {
		...createImageObject({
			resourceUid: "used",
			x: 0,
			y: 0,
			width: 10,
			height: 10,
		}),
		id: "image",
	};
	const layer = {
		...createDefaultLayer("layer", "Layer"),
		elementIds: ["image"],
	};
	Object.assign(state.document, {
		objects: { image },
		layerNodes: { [layer.id]: layer },
		layerTree: [{ id: layer.id }],
		resources: { used: file("used") },
	});
	const view = render(
		<PaplicoProvider paplico={{ uiState: state } as unknown as Paplico}>
			<AssetPanel />
		</PaplicoProvider>,
	);
	return { view, state };
}

function file(uid: string): EmbeddedFile {
	return {
		uid,
		type: "file",
		name: `${uid}.png`,
		mimeType: "image/png",
		bin: new Uint8Array(),
	} as unknown as EmbeddedFile;
}
