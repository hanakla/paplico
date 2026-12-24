import { localAppearances } from "../../../document/appearancePresets";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import {
	type AnyArtObject,
	type Filter,
	isFilterEnabled,
	type Solid3DBaseParams,
} from "../../../schema";
import type { BufferArena } from "../../canvas/00_gpu/BufferArena";
import { MeshLitPass } from "../../canvas/00_gpu/MeshLitPass";
import type { RenderSurface } from "../../canvas/00_gpu/RenderSurface";
import type { TexturePool } from "../../canvas/00_gpu/TexturePool";
import type {
	AppearanceCache,
	AppearanceCacheEntry,
} from "../../canvas/01_caches/AppearanceCache";
import type { FilterUnderlay } from "../../canvas/02_primitives/FilterRenderer";
import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import { REVOLVE_SOLID_STRATEGY } from "../Revolve3DFilter/Revolve3DFilter";
import {
	EXTRUDE_SOLID_STRATEGY,
	type ExtrudeFrameEntry,
	ExtrudeMeshBaker,
	type ExtrudeOutline,
	type PlannedSolid,
	type SolidSource,
	type SolidTextOutline,
} from "./ExtrudeMeshBaker";
import { RefractionCompositor } from "./RefractionCompositor";
import {
	buildGlassUnderlays,
	type Solid3DFilterLookup,
	splitFiltersAfterGlass,
} from "./solidCompositing";

/** Cache entry whose content the current recording draws. */
interface RecordedEntry {
	readonly cache: AppearanceCache;
	readonly elementId: string;
	readonly appearanceUid: string;
}

/** Cache entries that hold the underlays of one element's glass solids. */
interface UnderlayRecord {
	readonly elementId: string;
	readonly processor: string;
	readonly appearanceUids: ReadonlySet<string>;
}

/**
 * GPU passes that draw 3D solids: the lit mesh and the refraction of glass.
 * Use one instance per renderer that records and submits on its own, because
 * the uniform buffers are reused once that renderer has submitted.
 */
export class Solid3DPasses {
	public readonly refraction: RefractionCompositor;
	private readonly meshPass: MeshLitPass;
	private readonly bakers: ReadonlyMap<string, ExtrudeMeshBaker>;
	/** Entries to drop when the recording is not submitted. */
	private readonly recordedEntries: RecordedEntry[] = [];
	private readonly underlayRecords = new WeakMap<
		AppearanceCache,
		Map<string, UnderlayRecord>
	>();

	public constructor(
		private readonly device: GPUDevice,
		private readonly bufferArena: BufferArena,
		colorFormat: GPUTextureFormat,
		public readonly filterLookup: Solid3DFilterLookup,
	) {
		this.meshPass = new MeshLitPass(device, bufferArena, colorFormat);
		this.meshPass.initialize();
		this.refraction = new RefractionCompositor(device, bufferArena);
		this.refraction.initialize(colorFormat);
		this.bakers = new Map(
			[EXTRUDE_SOLID_STRATEGY, REVOLVE_SOLID_STRATEGY].map((strategy) => [
				strategy.processor,
				new ExtrudeMeshBaker(device, filterLookup, strategy),
			]),
		);
	}

	/** Whether the filter is an enabled 3D solid that these passes draw. */
	public drawsFilter(filter: Filter): boolean {
		return isFilterEnabled(filter) && this.bakers.has(filter.processor);
	}

	public buildOutline(
		processor: string,
		element: AnyArtObject,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		parentGroupMap: ReadonlyMap<string, string>,
		compoundPathCache: CompoundPathCache,
		textOutlines: ReadonlyMap<string, SolidTextOutline>,
		filterLookup: Solid3DFilterLookup,
	): {
		outline: ExtrudeOutline | null;
		pendingTextIds: ReadonlySet<string>;
	} {
		return this.getBaker(processor).buildOutline(
			element,
			elementsMap,
			parentGroupMap,
			compoundPathCache,
			textOutlines,
			filterLookup,
		);
	}

	public getMeshSettings(
		filter: Filter,
		rasterScale: number,
	): ReturnType<ExtrudeMeshBaker["getMeshSettings"]> {
		return this.getBaker(filter.processor).getMeshSettings(
			filter.paramData.params as Solid3DBaseParams,
			rasterScale,
		);
	}

	/** See `ExtrudeMeshBaker.planSolid`. */
	public planSolid(
		cache: AppearanceCache,
		elementId: string,
		source: SolidSource,
	): PlannedSolid | null {
		return this.getBaker(source.app.processor).planSolid(source, {
			get: (uid) => cache.get(elementId, uid),
			set: (uid, entry) => cache.set(elementId, uid, entry),
		});
	}

	/** See `ExtrudeMeshBaker.bakePlannedSolid`. */
	public bakeSolid(
		encoder: GPUCommandEncoder,
		texturePool: TexturePool,
		cache: AppearanceCache,
		elementId: string,
		solid: PlannedSolid,
		albedo: RenderSurface | null,
		replacedTextures: GPUTexture[],
		profiler?: GPUTimingProfiler | null,
	): ExtrudeFrameEntry {
		if (!solid.cachedBake) {
			this.recordedEntries.push({
				cache,
				elementId,
				appearanceUid: solid.app.uid,
			});
		}
		return this.getBaker(solid.app.processor).bakePlannedSolid(
			encoder,
			this.meshPass,
			texturePool,
			solid,
			albedo,
			replacedTextures,
			profiler,
		);
	}

	/**
	 * Build what `underlayFilters` draw beneath the glass solids of an element,
	 * and drop the ones that it had before and no longer has. The textures belong
	 * to the cache. A filter that declines is returned in `fallbackFilters`.
	 */
	public bakeUnderlays(
		encoder: GPUCommandEncoder,
		texturePool: TexturePool,
		cache: AppearanceCache,
		elementId: string,
		processor: string,
		underlayFilters: readonly Filter[],
		solids: readonly ExtrudeFrameEntry[],
		rasterScale: number,
		profiler?: GPUTimingProfiler | null,
	): { layers: FilterUnderlay[]; fallbackFilters: Filter[] } {
		const { layers, fallbackFilters, writtenUids } = buildGlassUnderlays(
			this.device,
			encoder,
			this.bufferArena,
			texturePool,
			this.filterLookup,
			underlayFilters,
			solids,
			{
				get: (uid) => cache.get(elementId, uid),
				set: (uid: string, entry: AppearanceCacheEntry) => {
					cache.set(elementId, uid, entry);
					this.recordedEntries.push({ cache, elementId, appearanceUid: uid });
				},
			},
			rasterScale,
			profiler,
		);
		this.replaceUnderlayRecord(cache, {
			elementId,
			processor,
			appearanceUids: writtenUids,
		});
		return { layers, fallbackFilters };
	}

	/**
	 * Drop the underlays of elements that are gone, or whose filters no longer
	 * put one beneath a glass solid. An element that is only out of view keeps
	 * them.
	 */
	public releaseStaleUnderlays(
		cache: AppearanceCache,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
	): void {
		const records = this.underlayRecords.get(cache);
		if (!records) return;
		for (const { elementId, processor } of [...records.values()]) {
			const element = elementsMap.get(elementId);
			const { underlay } = splitFiltersAfterGlass(
				localAppearances(element?.filters),
				processor,
				this.filterLookup,
			);
			if (underlay.length > 0) continue;
			this.replaceUnderlayRecord(cache, {
				elementId,
				processor,
				appearanceUids: new Set(),
			});
		}
	}

	/** Keep the recorded cache entries. Call right after the submit. */
	public afterSubmit(): void {
		this.recordedEntries.length = 0;
	}

	/**
	 * Drop the cache entries whose commands will not run. Call it before the
	 * caches flush their deferred destroys.
	 */
	public abort(): void {
		for (const { cache, elementId, appearanceUid } of this.recordedEntries) {
			cache.deleteEntry(elementId, appearanceUid);
		}
		this.recordedEntries.length = 0;
	}

	public destroy(): void {
		this.recordedEntries.length = 0;
		this.meshPass.destroy();
		this.refraction.destroy();
	}

	private replaceUnderlayRecord(
		cache: AppearanceCache,
		record: UnderlayRecord,
	): void {
		let records = this.underlayRecords.get(cache);
		if (!records) {
			records = new Map();
			this.underlayRecords.set(cache, records);
		}
		const recordKey = `${record.processor}::${record.elementId}`;
		for (const uid of records.get(recordKey)?.appearanceUids ?? []) {
			if (record.appearanceUids.has(uid)) continue;
			cache.deleteEntry(record.elementId, uid);
		}
		if (record.appearanceUids.size > 0) records.set(recordKey, record);
		else records.delete(recordKey);
	}

	private getBaker(processor: string): ExtrudeMeshBaker {
		const baker = this.bakers.get(processor);
		if (!baker) throw new Error(`Solid3DPasses: "${processor}" is no 3D solid`);
		return baker;
	}
}
