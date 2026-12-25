import type { AppearanceGeometry } from "../../../document/elementGeometry/filterCapabilities";
import type { Color, CubicBezierSegment, Filter } from "../../../schema";
import type {
	Filter2DHandler,
	FilterRegistry,
	FilterUnderlayPassBindings,
	RegisterableFilterHandler,
} from "../../canvas/02_primitives/FilterRenderer";
import { DeferredTaskRunner } from "./DeferredTaskRunner";
import {
	createSubFilter,
	FilterHost,
	FilterIO,
	toBackdropBlurSigma,
} from "./FilterHost";
import {
	adjustParamColors,
	type FilterParamSchema,
	type FilterParamValues,
	getDefaultValue,
	getFallbackValue,
	interpolateParams,
	normalizeParams,
	type SavedFilterParams,
	scaleParams,
} from "./filterParams";
import { createUnderlayBaker } from "./filterUnderlay";
import { SOLID_3D_PROCESSORS } from "./solid3DParams";

/** Version of the contract between a filter and the engine: the shader
 *  prelude, `FilterHost`, and `FilterIO`. */
export const FILTER_ABI_VERSION = 1;

type SourceRenderArea = "full-element" | "visible-part";

/** Where a filter runs. */
export interface FilterPlacement {
	/** World size of the element, when it is known. */
	readonly bounds?: { width: number; height: number };
	/** Whether the filter runs on what lies behind the element. */
	readonly appliesToBackdrop: boolean;
}

export interface FilterReads {
	/** What lies behind the element. */
	readonly backdrop?: boolean;
	/** `io.sourceGraphic` */
	readonly sourceGraphic?: boolean;
	/** `io.coverageMask` */
	readonly coverageMask?: boolean;
	/** World sigma that `io.getBackdropBlur` will be asked for. */
	readonly backdropBlurWorldSigma?: number;
}

/** The appearance that a filter runs for. */
export interface FilterInvocation {
	readonly uid: string;
	readonly appliesToBackdrop: boolean;
}

interface FilterLifecycle {
	initialize?(host: FilterHost): void | Promise<void>;
	destroy?(): void;
}

/** Processes the rasterized element. */
interface RasterFilterInstance<S extends FilterParamSchema>
	extends FilterLifecycle {
	/** Record the passes that turn `io.source` into `io.target`. */
	postProcess(
		io: FilterIO,
		params: FilterParamValues<S>,
		invocation: FilterInvocation,
	): void;
	/**
	 * Draw what the filter adds beneath the element, without the element, from its
	 * silhouette alone. The engine draws the element over the result, which has to
	 * give the picture that `postProcess` makes. For a filter whose own part does
	 * not depend on the colors of the element, as a shadow does not.
	 *
	 * The alpha of `io.source` holds the silhouette. The textures reach past it by
	 * `getExpansionWorldMargin` or more. The engine keeps the result until the
	 * silhouette or the parameters change, so a glass solid does not blur its
	 * shadow again in a pan. `io.dispatchDeferredTask` never has a result here.
	 */
	postProcessUnderlay?(io: FilterIO, params: FilterParamValues<S>): void;
	preProcess?: never;
	preProcessAppearance?: never;
}

/** Deforms the path of an element before it is rasterized. */
interface SegmentFilterInstance<S extends FilterParamSchema>
	extends FilterLifecycle {
	preProcess(
		segments: CubicBezierSegment[],
		params: FilterParamValues<S>,
	): CubicBezierSegment[];
	preProcessAppearance?: never;
	postProcess?: never;
}

/** Deforms the path together with the appearance that draws it, as in
 *  `FilterCapabilities.preProcessAppearance`. */
interface AppearanceFilterInstance<S extends FilterParamSchema>
	extends FilterLifecycle {
	preProcessAppearance(
		geometry: AppearanceGeometry,
		params: FilterParamValues<S>,
	): AppearanceGeometry[];
	preProcess?: never;
	postProcess?: never;
}

/** What a filter holds while it is registered. One instance serves a device
 *  until it is lost. */
export type FilterInstance<S extends FilterParamSchema> =
	| RasterFilterInstance<S>
	| SegmentFilterInstance<S>
	| AppearanceFilterInstance<S>;

/** Finds the filters that a filter contains. */
export interface SubFilterRegistry {
	/** Undefined when no filter is registered as `id`. */
	getFilter(id: string): SubFilter | undefined;
}

/** What the filter around another one can ask it. `params` are the parameters of
 *  the inner filter, in the version that it declares. */
export interface SubFilter {
	getExpansionWorldMargin(
		params: object,
		bounds?: { width: number; height: number },
	): number;
	getMaxSampleWorldDistance(
		params: object,
		bounds: { width: number; height: number },
	): number;
	normalizeParams(params: object): unknown;
	scaleParams(params: object, scale: readonly [number, number]): unknown;
	adjustColors(params: object, adjustColor: (color: Color) => Color): unknown;
}

/** How the engine treats a filter. */
interface FilterAttributes<S extends FilterParamSchema> {
	/**
	 * Resolution that the source is drawn at.
	 *
	 * - `view`: that of the screen. A zoom draws the source again with more or
	 *   less detail.
	 * - `document`: that of the document, at every zoom. An element too large to
	 *   be drawn at it follows the zoom all the same. A zoom does not change the
	 *   picture otherwise, which looks coarse when it is magnified. For a filter whose
	 *   picture depends on the number of pixels, as a sort of pixels does.
	 *
	 * `view` by default.
	 */
	readonly sourceResolution?: "view" | "document";
	/**
	 * Part of the source that is drawn.
	 *
	 * - `full-element`: the whole element. For a filter that places something by
	 *   the center, the size or the edges of the element.
	 * - `visible-part`: what the screen shows, and what lies within
	 *   `getMaxSampleWorldDistance` of it. A magnified element stays sharp and
	 *   draws faster. For a filter that reads only near each pixel and takes every
	 *   position from the prelude.
	 *
	 * `full-element` by default.
	 */
	readonly sourceRenderArea?:
		| SourceRenderArea
		| ((params: FilterParamValues<S>) => SourceRenderArea);
	/** Whether the filter may sit under a fill or a stroke. Default true. */
	readonly usableAsSubFilter?: boolean;
}

export interface FilterDefinition<S extends FilterParamSchema> {
	/** Version the filter was written for. */
	readonly abi: typeof FILTER_ABI_VERSION;
	/** The `processor` that documents name the filter by. */
	readonly id: string;
	/** Group that the filter belongs to. The menus of the app group the builtin
	 *  filters by their own catalog. */
	readonly category?: string;
	readonly params: S;
	/** Version of `params`, a whole number from 1 on. Raise it when saved
	 *  parameters need `upgradeParams`. Documents keep it with the parameters, as
	 *  `paramData.version`. Default 1. */
	readonly paramsVersion?: number;
	readonly attributes?: FilterAttributes<S>;
	/** Bring parameters that were saved with an older version to the current one.
	 *  A document is not changed by it until the filter is edited. */
	upgradeParams?(
		saved: Record<string, unknown>,
		savedVersion: number,
	): Record<string, unknown>;
	/** World distance that the output reaches past the element. Default 0. */
	getExpansionWorldMargin?(
		params: FilterParamValues<S>,
		placement: FilterPlacement,
		registry: SubFilterRegistry,
	): number;
	/** World distance that the read behind one output pixel reaches. Default 0. */
	getMaxSampleWorldDistance?(
		params: FilterParamValues<S>,
		bounds: { width: number; height: number },
		registry: SubFilterRegistry,
	): number;
	/** Texels per world unit past which the output shows no more detail. By
	 *  default it keeps the detail of the input. */
	getDetailDensity?(params: FilterParamValues<S>): number;
	/** What the filter reads besides its input. Default nothing. */
	getReads?(params: FilterParamValues<S>): FilterReads;
	/** Defs of the document that the parameters reference. */
	collectReferencedDefIds?(params: FilterParamValues<S>): string[];
	// In the four hooks below, `fallback` does what the schema says, and
	// `registry` finds the filters that this one contains.
	/** Replaces how the schema normalizes updated parameters. */
	onNormalizeParams?(
		params: FilterParamValues<S>,
		fallback: () => FilterParamValues<S>,
		registry: SubFilterRegistry,
	): FilterParamValues<S>;
	/** Replaces how the schema scales the parameters. */
	onScaleParams?(
		params: FilterParamValues<S>,
		scale: readonly [number, number],
		fallback: () => FilterParamValues<S>,
		registry: SubFilterRegistry,
	): FilterParamValues<S>;
	/** Replaces how the schema mixes the parameters of two blend keys. */
	onInterpolateParams?(
		from: FilterParamValues<S>,
		to: FilterParamValues<S>,
		t: number,
		fallback: () => FilterParamValues<S>,
		registry: SubFilterRegistry,
	): FilterParamValues<S>;
	/** Replaces how the schema recolors the parameters. */
	onAdjustColors?(
		params: FilterParamValues<S>,
		adjustColor: (color: Color) => Color,
		fallback: () => FilterParamValues<S>,
		registry: SubFilterRegistry,
	): FilterParamValues<S>;
	/** Left out by an appearance that the renderer draws itself. */
	setup?(): FilterInstance<S>;
}

/** A filter whose parameters are known only at run time. */
export type AnyFilterDefinition = FilterDefinition<FilterParamSchema>;

/** The parameters that documents hold for a filter. */
export type InferFilterParams<D> =
	D extends FilterDefinition<infer S> ? SavedFilterParams<S> : never;

/** Declare a filter. Its parameters are typed after `params`. */
export function defineFilter<const S extends FilterParamSchema>(
	definition: FilterDefinition<S>,
): FilterDefinition<S> {
	assertSupportedAbi(definition);
	const { id, paramsVersion = 1, upgradeParams } = definition;
	if (!Number.isInteger(paramsVersion) || paramsVersion < 1) {
		throw new Error(`Filter "${id}" needs a whole paramsVersion from 1 on`);
	}
	if (upgradeParams && paramsVersion === 1) {
		throw new Error(
			`Filter "${id}" has nothing to upgrade from until its paramsVersion is 2`,
		);
	}
	return definition;
}

/**
 * The parameters of a filter as `definition` works with them: upgraded to its
 * version, and with the ones that a document lacks. For those a new filter gets
 * `default`, and a saved one `missing`.
 */
export function readFilterParams<S extends FilterParamSchema>(
	{ params: schema, paramsVersion = 1, upgradeParams }: FilterDefinition<S>,
	paramData: Filter["paramData"],
	isNew = false,
): FilterParamValues<S> {
	const saved = (paramData.params ?? {}) as Record<string, unknown>;
	const savedVersion = parseParamsVersion(paramData);
	const params: Record<string, unknown> = {
		...(savedVersion < paramsVersion
			? (upgradeParams?.(saved, savedVersion) ?? saved)
			: saved),
	};
	for (const [key, field] of Object.entries(schema)) {
		const value = params[key];
		const isUsable =
			value != null && (typeof value !== "number" || Number.isFinite(value));
		if (isUsable) continue;
		const fallback = isNew ? getDefaultValue(field) : getFallbackValue(field);
		if (fallback === undefined) delete params[key];
		else params[key] = fallback;
	}
	return params as FilterParamValues<S>;
}

/** A document without the field holds version 1. */
function parseParamsVersion({ version }: Filter["paramData"]): number {
	return Number.parseInt(version, 10) || 1;
}

export function assertSupportedAbi({ id, abi }: AnyFilterDefinition): void {
	if (abi === FILTER_ABI_VERSION) return;
	throw new Error(
		`Filter "${id}" needs ABI version ${abi}, but the engine supports ${FILTER_ABI_VERSION}`,
	);
}

/** A handler made from a definition. It has the hooks that are optional in
 *  `Filter2DHandler`. */
type DefinedFilterHandler = RegisterableFilterHandler &
	Required<
		Pick<
			Filter2DHandler,
			| "getRenderConfigure"
			| "getBackdropBlurSigma"
			| "onInterpolate"
			| "onNormalizeFilter"
			| "onAdjustColor"
			| "destroy"
		>
	>;

export function createFilterHandler<S extends FilterParamSchema>(
	definition: FilterDefinition<S>,
	/** Finds the filters that this one contains. */
	handlers: FilterRegistry = { getHandler: () => undefined },
): DefinedFilterHandler {
	const registry = createSubFilterRegistry(handlers);
	const {
		params: schema,
		paramsVersion = 1,
		attributes: { sourceResolution, sourceRenderArea, usableAsSubFilter } = {},
		collectReferencedDefIds,
	} = definition;
	const isSolid = SOLID_3D_PROCESSORS.some((id) => id === definition.id);
	const instance = definition.setup?.();
	let host: FilterHost | null = null;
	let deferredTasks: DeferredTaskRunner | null = null;
	let bakeUnderlay: ReturnType<typeof createUnderlayBaker> | null = null;
	const readParams = (filter: Filter): FilterParamValues<S> =>
		readFilterParams(definition, filter.paramData);
	/** A document from a newer app keeps its version. */
	const withParams = (
		filter: Filter,
		params: FilterParamValues<S>,
	): Filter => ({
		...filter,
		paramData: {
			...filter.paramData,
			version: String(
				Math.max(paramsVersion, parseParamsVersion(filter.paramData)),
			),
			params,
		},
	});

	const common = {
		paramsVersion,
		usableAsSubFilter,
		initialize: async (device: GPUDevice, format: GPUTextureFormat) => {
			host = new FilterHost(device, format);
			deferredTasks = null;
			bakeUnderlay = null;
			await instance?.initialize?.(host);
		},
		destroy: () => {
			instance?.destroy?.();
			deferredTasks = null;
		},
		...(isSolid && { replacesElementRender: () => true }),
		...(collectReferencedDefIds && {
			collectReferencedDefIds: (filter: Filter) =>
				collectReferencedDefIds(readParams(filter)),
		}),
		getRenderConfigure: (filter: Filter) => {
			const params = readParams(filter);
			const {
				backdrop = false,
				sourceGraphic = false,
				coverageMask = false,
			} = definition.getReads?.(params) ?? {};
			return {
				needsBackdrop: backdrop,
				needsSourceTexture: !isSolid,
				needsSourceGraphic: sourceGraphic,
				needsMask: coverageMask,
				usesDocumentResolution: sourceResolution === "document",
				cropSafe:
					(typeof sourceRenderArea === "function"
						? sourceRenderArea(params)
						: sourceRenderArea) === "visible-part",
			};
		},
		getBackdropBlurSigma: (filter: Filter, texelsPerWorld: number) =>
			toBackdropBlurSigma(
				definition.getReads?.(readParams(filter)).backdropBlurWorldSigma ?? 0,
				texelsPerWorld,
			),
		getExpansionMargin: (
			filter: Filter,
			bounds?: { width: number; height: number },
		) =>
			definition.getExpansionWorldMargin?.(
				readParams(filter),
				{
					bounds,
					appliesToBackdrop: filter.applyToBackdrop === true,
				},
				registry,
			) ?? 0,
		getBackdropFootprint: (
			filter: Filter,
			bounds: { width: number; height: number },
		) =>
			definition.getMaxSampleWorldDistance?.(
				readParams(filter),
				bounds,
				registry,
			) ?? 0,
		getDetailDensity: (filter: Filter) =>
			definition.getDetailDensity?.(readParams(filter)) ??
			Number.POSITIVE_INFINITY,
		onNormalizeFilter: (filter: Filter, isNew?: boolean): Filter => {
			const current = readFilterParams(definition, filter.paramData, isNew);
			const fallback = () => normalizeParams(schema, current);
			return withParams(
				filter,
				definition.onNormalizeParams?.(current, fallback, registry) ??
					fallback(),
			);
		},
		onScaleFilter: (filter: Filter, scale: [number, number]) => {
			const params = readParams(filter);
			const fallback = () => scaleParams(schema, params, scale);
			return withParams(
				filter,
				definition.onScaleParams?.(params, scale, fallback, registry) ??
					fallback(),
			);
		},
		onInterpolate: (from: Filter, to: Filter, t: number) => {
			const a = readParams(from);
			const b = readParams(to);
			const fallback = () => interpolateParams(schema, a, b, t);
			return withParams(
				from,
				definition.onInterpolateParams?.(a, b, t, fallback, registry) ??
					fallback(),
			);
		},
		onAdjustColor: (filter: Filter, adjustColor: (color: Color) => Color) => {
			const params = readParams(filter);
			const fallback = () => adjustParamColors(schema, params, adjustColor);
			return withParams(
				filter,
				definition.onAdjustColors?.(params, adjustColor, fallback, registry) ??
					fallback(),
			);
		},
	} satisfies Filter2DHandler;

	if (instance?.preProcess) {
		return {
			...common,
			preProcess: (segments, filter) =>
				instance.preProcess(segments, readParams(filter)),
		};
	}
	if (instance?.preProcessAppearance) {
		return {
			...common,
			preProcessAppearance: (geometry, filter) =>
				instance.preProcessAppearance(geometry, readParams(filter)),
		};
	}
	if (instance?.postProcess) {
		return {
			...common,
			postProcess: (bindings, filter) => {
				const params = readParams(filter);
				const io = new FilterIO(bindings, (io, task) => {
					const { deferredTasks: queue, keptTextures } = bindings;
					queue?.noteDispatch();
					if (!host || !queue || !keptTextures) return null;
					deferredTasks ??= new DeferredTaskRunner(host);
					return deferredTasks.dispatch(io, queue, keptTextures, params, task);
				});
				try {
					instance.postProcess(io, params, {
						uid: filter.uid,
						appliesToBackdrop: filter.applyToBackdrop === true,
					});
				} finally {
					io.releaseScratchTextures();
				}
			},
			...(instance.postProcessUnderlay && {
				postProcessUnderlay: (
					bindings: FilterUnderlayPassBindings,
					filter: Filter,
				) => {
					if (!host) return null;
					bakeUnderlay ??= createUnderlayBaker(host);
					const params = readParams(filter);
					return bakeUnderlay(
						bindings,
						filter.uid,
						JSON.stringify([definition.id, params]),
						(bounds) => common.getExpansionMargin(filter, bounds),
						(io) => instance.postProcessUnderlay?.(io, params),
					);
				},
			}),
		};
	}
	return common;
}

function createSubFilterRegistry(handlers: FilterRegistry): SubFilterRegistry {
	return {
		getFilter: (id) => {
			const handler = handlers.getHandler(id);
			if (!handler) return undefined;
			const toFilter = (params: object) =>
				createSubFilter(id, params, handler.paramsVersion);
			return {
				getExpansionWorldMargin: (params, bounds) =>
					handler.getExpansionMargin(toFilter(params), bounds),
				getMaxSampleWorldDistance: (params, bounds) =>
					handler.getBackdropFootprint(toFilter(params), bounds),
				normalizeParams: (params) =>
					(handler.onNormalizeFilter?.(toFilter(params)) ?? toFilter(params))
						.paramData.params,
				scaleParams: (params, [x, y]) =>
					handler.onScaleFilter(toFilter(params), [x, y]).paramData.params,
				adjustColors: (params, adjustColor) =>
					(
						handler.onAdjustColor?.(toFilter(params), adjustColor) ??
						toFilter(params)
					).paramData.params,
			};
		},
	};
}
