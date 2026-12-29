import * as Y from "yjs";
import { extractDocumentFromYDoc } from "./collaboration/extractDocumentFromYDoc";
import {
	YjsProvider,
	type YjsProviderCallbacks,
} from "./collaboration/YjsProvider";
import { createDefaultLayer } from "./document/factory";
import { SpatialIndex } from "./document/SpatialIndex";
import { PaplicoCommands } from "./PaplicoCommands";
import { createRendererState } from "./renderer/rendererState";
import type { CustomElement } from "./schema";

describe("custom element commands", () => {
	it("should add an element to the current layer and undo it at once", () => {
		const { commands, store, addChart } = createFixture();

		const chart = addChart();

		expect(store.document.objects[chart.id]).toMatchObject({
			type: "custom",
			customType: "example/chart",
			data: { values: [0.3, 0.8], color: "#000000" },
			resourceUids: ["file-1"],
		});
		commands.undo();
		expect(store.document.objects).toEqual({});
	});

	it("should change only the keys of the data that it is given", () => {
		const { commands, addChart, readChart } = createFixture();
		const { id } = addChart();

		commands.updateCustomElement(id, { data: { color: "#ff0000" } });

		expect(readChart(id).data).toEqual({
			values: [0.3, 0.8],
			color: "#ff0000",
		});
	});

	it("should remove a key that is set to undefined", () => {
		const { commands, addChart, readChart } = createFixture();
		const { id } = addChart();

		commands.updateCustomElement(id, { data: { color: undefined } });

		expect(readChart(id).data).toEqual({ values: [0.3, 0.8] });
	});

	it("should keep both changes when two peers change different keys", () => {
		const { commands, provider, addChart, readChart } = createFixture();
		const { id } = addChart();
		const peer = createFixture();
		Y.applyUpdate(peer.provider.ydoc, Y.encodeStateAsUpdate(provider.ydoc));
		peer.sync();

		commands.updateCustomElement(id, { data: { values: [1, 1] } });
		peer.commands.updateCustomElement(id, { data: { color: "#ff0000" } });
		Y.applyUpdate(provider.ydoc, Y.encodeStateAsUpdate(peer.provider.ydoc));

		expect(readChart(id).data).toEqual({ values: [1, 1], color: "#ff0000" });
	});

	it("should leave a locked element as it is", () => {
		const { commands, addChart, readChart } = createFixture();
		const { id } = addChart();
		commands.updateElement("", id, { locked: true });

		commands.updateCustomElement(id, { data: { color: "#ff0000" } });

		expect(readChart(id).data.color).toBe("#000000");
	});

	it("should move a duplicate by the offset", () => {
		const { commands, addChart, readChart } = createFixture();
		const { id } = addChart();

		const [copyId] = commands.duplicateElementsByIds([id], { x: 30, y: -20 });

		expect(readChart(copyId)).toMatchObject({ x: 40, y: 0 });
	});

	it("should scale the rect when the element is resized", () => {
		const { commands, addChart, readChart, spatial } = createFixture();
		const { id } = addChart();
		const frame = spatial.getElementFrame(id);
		if (!frame) throw new Error("the element should have a frame");

		commands.resizeElements([id], frame, {
			minX: -90,
			minY: -30,
			maxX: 310,
			maxY: 170,
			width: 400,
			height: 200,
		});

		const { width, height } = readChart(id);
		expect(width).toBeCloseTo(400);
		expect(height).toBeCloseTo(200);
	});
});

function createFixture() {
	const store = createRendererState();
	const callbacks: YjsProviderCallbacks = {
		onDocumentUpdate: (document) => {
			store.document = document;
		},
		onObjectsChange: () => sync(),
		onLayersUpdate: () => {},
		getCurrentLayerId: () => store.currentLayerId,
		setCurrentLayerId: (id) => {
			store.currentLayerId = id;
		},
	};
	const provider = new YjsProvider({ callbacks });
	const spatial = new SpatialIndex(store);
	const sync = () => {
		store.document = extractDocumentFromYDoc(provider.ydoc);
		spatial.rebuildAllIndices();
		spatial.rebuildParentGroupMap();
	};
	const commands = new PaplicoCommands({
		store,
		yjsProvider: provider,
		spatial,
		isReadonly: () => false,
	});
	provider.addLayer(createDefaultLayer("layer", "layer"));
	store.currentLayerId = "layer";
	sync();
	provider.clearUndoHistory();

	return {
		commands,
		provider,
		spatial,
		store,
		sync,
		addChart(): CustomElement {
			const chart = commands.addCustomElement({
				customType: "example/chart",
				x: 10,
				y: 20,
				width: 200,
				height: 100,
				data: { values: [0.3, 0.8], color: "#000000" },
				resourceUids: ["file-1"],
			});
			if (!chart) throw new Error("the element should be added");
			return chart;
		},
		readChart(id: string): CustomElement {
			const element = store.document.objects[id];
			if (element?.type !== "custom") throw new Error(`${id} is no chart`);
			return element;
		},
	};
}
