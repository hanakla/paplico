import { ImageData } from "@napi-rs/canvas";
import type { PendingPixels } from "../00_gpu/TextureReadback";
import {
	type DeferredFilterTask,
	DeferredFilterTasks,
} from "./DeferredFilterTasks";
import { closeFilterTextures, createFilterTextures } from "./filterTextures";

describe("DeferredFilterTasks", () => {
	let tasks: DeferredFilterTasks;
	const onResultArrived = vi.fn();

	beforeEach(() => {
		vi.stubGlobal("ImageData", ImageData);
		onResultArrived.mockClear();
		tasks = new DeferredFilterTasks(createMockDevice(), onResultArrived);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	/** What a render does with a task. Returns the picture that it shows. */
	const render = (
		task: DeferredFilterTask,
		recordInput: () => PendingPixels,
	): GPUTexture | null => {
		const { result, needsInput } = tasks.request(task);
		if (needsInput) tasks.enqueue(task, recordInput());
		return result;
	};

	it("should return the result of an earlier render, and count its arrival", async () => {
		const task = createTask();

		expect(render(task, createInput)).toBeNull();
		tasks.startAfterSubmit();
		expect(await tasks.settle()).toBe(true);

		expect(render(task, createInput)).not.toBeNull();
		expect(tasks.getResultRevision("filter-1")).toBe(1);
		expect(onResultArrived).toHaveBeenCalledTimes(1);
		expect(tasks.hasPending).toBe(false);
	});

	it("should run at most two tasks for a filter of an element at a time", async () => {
		const textures = createFilterTextures();
		const recordInput = vi.fn(createInput);
		for (const frameKey of ["a", "b", "c"]) {
			render(createTask({ textures, frameKey }), recordInput);
			tasks.startAfterSubmit();
		}
		expect(recordInput).toHaveBeenCalledTimes(2);

		await tasks.settle();
		render(createTask({ textures, frameKey: "c" }), recordInput);

		expect(recordInput).toHaveBeenCalledTimes(3);
	});

	it("should not count the tasks of another canvas", () => {
		const recordInput = vi.fn(createInput);
		for (let canvas = 0; canvas < 3; canvas++) {
			render(createTask(), recordInput);
			tasks.startAfterSubmit();
		}

		expect(recordInput).toHaveBeenCalledTimes(3);
	});

	it("should run once for an element that one render draws twice", async () => {
		const task = createTask();
		const recordInput = vi.fn(createInput);

		render(task, recordInput);
		render(task, recordInput);
		tasks.startAfterSubmit();
		await tasks.settle();

		expect(recordInput).toHaveBeenCalledTimes(1);
		expect(onResultArrived).toHaveBeenCalledTimes(1);
	});

	it("should not run again for the same input and parameters", async () => {
		const task = createTask();
		const runTask = async (task: DeferredFilterTask, color: number) => {
			render(task, () => createInput(color));
			tasks.startAfterSubmit();
			return tasks.settle();
		};
		await runTask(task, 10);

		expect(await runTask(task, 10)).toBe(false);
		expect(task.makeImage).toHaveBeenCalledTimes(1);
		expect(await runTask(task, 20)).toBe(true);
		expect(await runTask({ ...task, paramsKey: "other" }, 20)).toBe(true);
		expect(task.makeImage).toHaveBeenCalledTimes(3);
	});

	it("should ask for another render when one came while a task ran", async () => {
		const task = createTask();
		render(task, createInput);
		tasks.startAfterSubmit();
		await tasks.settle();
		onResultArrived.mockClear();

		render(task, createInput);
		tasks.startAfterSubmit();
		render(task, createInput);

		expect(await tasks.settle()).toBe(true);
		expect(task.makeImage).toHaveBeenCalledTimes(1);
		expect(onResultArrived).toHaveBeenCalledTimes(1);
	});

	it("should keep nothing that arrives after its canvas closed", async () => {
		const task = createTask();
		const input = createInput();
		render(task, () => input);
		tasks.startAfterSubmit();
		closeFilterTextures(task.textures);

		expect(await tasks.settle()).toBe(false);
		expect(task.textures.entries.size).toBe(0);
		expect(onResultArrived).not.toHaveBeenCalled();
		expect(input.destroy).toHaveBeenCalledTimes(1);
	});

	it("should give up the input of a render that was not submitted", () => {
		const task = createTask();
		const input = createInput();
		render(task, () => input);

		tasks.discardWaiting();
		tasks.startAfterSubmit();

		expect(input.destroy).toHaveBeenCalledTimes(1);
		expect(tasks.hasPending).toBe(false);
	});
});

function createTask(
	overrides: Partial<DeferredFilterTask> = {},
): DeferredFilterTask {
	return {
		textures: createFilterTextures(),
		owner: "path-1::filter",
		frameKey: "frame",
		paramsKey: "params",
		filterUid: "filter-1",
		makeImage: vi.fn(async (pixels) => pixels),
		...overrides,
	};
}

function createInput(color = 0): PendingPixels {
	return {
		width: 1,
		height: 1,
		read: async () => new Uint8Array([color, 0, 0, 255]),
		destroy: vi.fn(),
	};
}

function createMockDevice(): GPUDevice {
	return {
		createTexture: () => ({
			width: 1,
			height: 1,
			depthOrArrayLayers: 1,
			mipLevelCount: 1,
			sampleCount: 1,
			format: "rgba8unorm",
			destroy: vi.fn(),
		}),
		queue: { writeTexture: vi.fn() },
	} as unknown as GPUDevice;
}
