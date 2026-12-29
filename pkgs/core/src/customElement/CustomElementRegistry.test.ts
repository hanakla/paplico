import { createCustomElement } from "../document/factory";
import type { CustomElementInstance } from "../renderer/CustomElementInstance";
import type { CustomElement } from "../schema";
import { CustomElementRegistry } from "./CustomElementRegistry";
import { defineCustomElement } from "./defineCustomElement";

describe("CustomElementRegistry", () => {
	it("should draw nothing when the definition refuses the data", () => {
		const { registry, instance } = setUpRegistry();

		expect(registry.resolve(requestPicture({ value: "broken" }))).toBeNull();
		expect(instance.resolve).not.toHaveBeenCalled();
	});

	it("should pass the checked data to the definition", () => {
		const { registry, instance } = setUpRegistry();

		registry.resolve(requestPicture({ value: 3, unknownKey: true }));

		expect(instance.resolve.mock.calls[0][0].data).toBe(3);
	});

	it("should release a drawn element once it left the document and no tool shows it", () => {
		const { registry, instance, onElementReleased } = setUpRegistry();
		const request = requestPicture({ value: 1 });
		const { element } = request;
		registry.resolve(request);

		registry.releaseMissingElements({ [element.id]: element }, undefined);
		registry.releaseMissingElements({}, element);
		expect(instance.releaseElement).not.toHaveBeenCalled();

		registry.releaseMissingElements({}, undefined);
		registry.releaseMissingElements({}, undefined);
		expect(instance.releaseElement.mock.calls).toEqual([[element.id]]);
		expect(onElementReleased.mock.calls).toEqual([
			[element.customType, element.id],
		]);
	});

	it("should report new pictures until the definition is unregistered", () => {
		const { registry, instance, onPictureChange } = setUpRegistry();
		const notify = instance.subscribe.mock.calls[0][0];

		notify();
		expect(onPictureChange.mock.calls).toEqual([["example/value"]]);

		expect(registry.unregister("example/value")).toBe(true);
		expect(instance.unsubscribe).toHaveBeenCalledOnce();
		expect(instance.destroy).toHaveBeenCalledOnce();
		expect(registry.unregister("example/value")).toBe(false);
		expect(registry.resolve(requestPicture({ value: 1 }))).toBeNull();
	});

	it("should free the earlier definition when its type is registered again", () => {
		const { registry, instance, definition } = setUpRegistry();

		registry.register(definition);

		expect(instance.destroy).toHaveBeenCalledOnce();
	});
});

function setUpRegistry() {
	const unsubscribe = vi.fn();
	const instance = {
		resolve: vi.fn<CustomElementInstance<number>["resolve"]>(() => null),
		subscribe: vi.fn((_listener: () => void) => unsubscribe),
		releaseElement: vi.fn(),
		destroy: vi.fn(),
	};
	const definition = defineCustomElement({
		type: "example/value",
		parseData: (data) => {
			const { value } = data as { value?: unknown };
			return typeof value === "number" ? value : null;
		},
		setup: () => instance,
	});
	const onPictureChange = vi.fn();
	const onElementReleased = vi.fn();
	const registry = new CustomElementRegistry(
		onPictureChange,
		onElementReleased,
	);
	registry.register(definition);
	return {
		registry,
		definition,
		onPictureChange,
		onElementReleased,
		instance: { ...instance, unsubscribe },
	};
}

function requestPicture(data: CustomElement["data"]) {
	return {
		element: createCustomElement({
			customType: "example/value",
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			data,
		}),
		rasterScale: 1,
		resources: {},
		sharedData: null,
		device: {} as GPUDevice,
	};
}
