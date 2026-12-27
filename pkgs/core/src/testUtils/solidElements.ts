import { vi } from "vitest";
import { CompoundPathCache } from "../document/elementGeometry/CompoundPathCache";
import { createIdentityTransform } from "../document/factory";
import type { FilterUnderlayPassBindings } from "../renderer/canvas/02_primitives/FilterRenderer";
import type {
	SolidFilterLookup,
	SolidResources,
} from "../renderer/canvas/04_scene/planSolid3D";
import { extrude3DFilter } from "../renderer/filters/Extrude3DFilter/Extrude3DFilter";
import { createFilterHandler } from "../renderer/filters/shared/defineFilter";
import type { AnyArtObject, Extrude3DParams, Filter, Path } from "../schema";
import { generateRectangleSegments } from "../utils/geometry/generate/shapeSegments";

/** Keeps one layer beneath the glass in the cache of the element. */
const SHADOW_HANDLER = {
	postProcess: () => undefined,
	postProcessUnderlay: (
		{ appearanceCache }: FilterUnderlayPassBindings,
		{ uid }: Filter,
	) => {
		appearanceCache?.set(uid, { hash: "", bytes: 0, destroy: () => {} });
		return {};
	},
};

export function createSolidPath(
	params: Partial<Extrude3DParams> = {},
	flatFilters: Filter[] = [],
	material: Partial<Extrude3DParams["material"]> = {},
): Path {
	return {
		type: "path",
		id: "path-1",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		segments: generateRectangleSegments({ x: -50, y: -50 }, { x: 50, y: 50 }),
		filters: [
			...flatFilters,
			createFilter("extrude3d", {
				depth: 20,
				rotationDeg: [0, 0, 0],
				perspective: 0,
				...params,
				material: { shading: "flat", lightDir: [0, 0, 1], ...material },
			}),
		],
	};
}

export function createFilter(processor: string, params: unknown): Filter {
	return {
		uid: `${processor}-1`,
		processor,
		enabled: true,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

export function createResources(
	elements: readonly AnyArtObject[],
): SolidResources {
	return {
		elementsMap: new Map(elements.map((element) => [element.id, element])),
		parentGroupMap: new Map(),
		compoundPaths: new CompoundPathCache(),
		filterCapabilities: createFilterLookup(),
		textOutlines: new Map(),
		patterns: new Map(),
		paintHashLookups: { filterCapabilities: createFilterLookup() },
		rasterScale: 1,
	};
}

export function createFilterLookup(): SolidFilterLookup {
	return {
		getHandler: (processor: string) =>
			({
				extrude3d: createFilterHandler(extrude3DFilter),
				"test-shadow": SHADOW_HANDLER,
			})[processor],
	} as unknown as SolidFilterLookup;
}

export function createFakeTexture(width: number, height: number): GPUTexture {
	return {
		width,
		height,
		format: "rgba16float",
		createView: vi.fn(() => ({})),
		destroy: vi.fn(),
	} as unknown as GPUTexture;
}

export function createFakeDevice() {
	return {
		createBuffer: vi.fn((_descriptor: GPUBufferDescriptor) => ({
			destroy: vi.fn(),
		})),
		createShaderModule: vi.fn(() => ({
			getCompilationInfo: () => Promise.resolve({ messages: [] }),
		})),
		createBindGroupLayout: vi.fn(() => ({})),
		createPipelineLayout: vi.fn(() => ({})),
		createRenderPipeline: vi.fn(() => ({})),
		createBindGroup: vi.fn(() => ({})),
		createSampler: vi.fn(() => ({})),
		createTexture: vi.fn(({ size }: GPUTextureDescriptor) => {
			const { width, height = 1 } = size as GPUExtent3DDictStrict;
			return createFakeTexture(width, height);
		}),
		queue: { writeBuffer: vi.fn() },
	};
}
