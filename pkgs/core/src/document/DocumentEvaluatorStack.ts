import type { AnyArtObject, Artboard, Document, LayerNode } from "../schema";
import { createNullProtoRecord } from "../utils/lang";
import { replaceEqualPropertiesWithPrevious } from "./compareElements";
import type { ObjectsChangeDelta } from "./objectsChangeDelta";

// 1. Main types and interfaces

export const HOST_EVALUATOR_PRIORITY = 0;
export const SESSION_EVALUATOR_PRIORITY = 100;
export const TOOL_PREVIEW_EVALUATOR_PRIORITY = 200;

/**
 * A transient (uncommitted, frame-only) element rendered within a layer.
 * Entries with `topLevel: false` are resolvable by ID (e.g. children of a
 * preview clone group) but are not appended to the layer's top-level
 * element list.
 */
export interface TransientElementEntry {
	layerId: string;
	element: AnyArtObject;
	topLevel?: boolean;
	/**
	 * True when the element's path geometry is actively growing frame-to-frame
	 * (local tool stroke preview and remote live strokes). Routes dab brushes
	 * through incremental live accumulation instead of persistent `StampCache`.
	 */
	liveGeometry?: boolean;
	/**
	 * True when this preview belongs to a local tool gesture inside the active
	 * container editing scope, so container isolation draws it undimmed.
	 */
	inEditingScope?: boolean;
}

export interface DocumentEvaluationPatch {
	/**
	 * Objects added or overridden at this evaluation stage.
	 * Unlisted IDs keep their input value from the stage below.
	 */
	readonly objects?: ReadonlyMap<string, AnyArtObject>;
	/** Optional layer-node projection (e.g. composition-scoped visibility). */
	readonly layerNodes?: Record<string, LayerNode>;
	/** Optional artboard projection (e.g. active composition dimensions). */
	readonly artboards?: Artboard[];
	/**
	 * Uncommitted transient elements rendered on their target layers without
	 * entering the evaluated document's `objects`, UI store, or `SpatialIndex`.
	 */
	readonly transientElements?: ReadonlyMap<string, TransientElementEntry>;
	/**
	 * Element IDs actively changing frame-to-frame (playback interpolation,
	 * live slider drag, tool drag preview). Render caches skip storing persistent
	 * bakes and composite snapshots while non-empty.
	 */
	readonly volatileIds?: ReadonlySet<string>;
}

export interface ElementMutationContext {
	readonly elementId: string;
	/** Raw element stored in the authoring Y.Doc (or evaluated fallback for virtual objects). */
	readonly authoringElement: AnyArtObject;
	/** Element state entering this evaluator stage. */
	readonly inputElement: AnyArtObject;
	/** Element state leaving this evaluator stage. */
	readonly evaluatedElement: AnyArtObject;
	/** Pending updates flowing downward from the top of the stack toward Y.Doc. */
	readonly updates: Partial<AnyArtObject>;
}

export type ElementMutationInterceptor = (
	ctx: ElementMutationContext,
) => Partial<AnyArtObject> | null;

export interface DocumentEvaluator {
	/**
	 * Execution order in the stack: lower runs closer to Authoring, higher runs
	 * closer to the screen. Defaults to `0` (`HOST_EVALUATOR_PRIORITY`).
	 */
	readonly priority?: number;
	evaluate(inputDoc: Document): DocumentEvaluationPatch | null;
	mutationInterceptor?: ElementMutationInterceptor;
}

export interface DocumentEvaluatorHandle {
	/** Re-evaluate from this stage upward and emit only net changed objects. */
	invalidate(): void;
	dispose(): void;
}

export interface EvaluatedChangeNotification {
	readonly evaluatedDoc: Document;
	readonly delta: ObjectsChangeDelta;
	readonly hasObjectChanges: boolean;
	readonly transformOnly: boolean;
	readonly previousLayerNodes: Record<string, LayerNode> | null;
	readonly layerTreeChanged: boolean;
	readonly artboardsChanged: boolean;
	readonly volatileChanged: boolean;
	readonly transientChanged: boolean;
	readonly isElementOverrideOnly: boolean;
}

interface DocumentEvaluatorStackCallbacks {
	onEvaluatedChange?: (event: EvaluatedChangeNotification) => void;
}

interface StageEntry {
	readonly id: number;
	readonly priority: number;
	readonly evaluator: DocumentEvaluator;
	inputDoc: Document;
	outputDoc: Document;
	transientElements: ReadonlyMap<string, TransientElementEntry>;
	volatileIds: ReadonlySet<string>;
}

const EMPTY_VOLATILE_SET: ReadonlySet<string> = new Set();
const EMPTY_TRANSIENT_MAP: ReadonlyMap<string, TransientElementEntry> =
	new Map();

// 2. Main class

export class DocumentEvaluatorStack {
	private authoringDoc: Document;
	/** Output of the highest external/session stage (below `elementOverrides`). */
	private preOverrideDoc: Document;
	private stagesVolatileIds: ReadonlySet<string> = EMPTY_VOLATILE_SET;
	private evaluatedDoc: Document;
	private volatileIds: ReadonlySet<string> = EMPTY_VOLATILE_SET;
	private transientElements: ReadonlyMap<string, TransientElementEntry> =
		EMPTY_TRANSIENT_MAP;
	private stages: StageEntry[] = [];
	private nextStageId = 1;

	/** Dedicated top-of-stack overlay for uncommitted existing-element overrides. */
	private readonly elementOverrides = new Map<string, AnyArtObject>();
	private readonly silentDroppedOverrideIds = new Set<string>();

	public constructor(
		initialDoc: Document,
		private readonly callbacks: DocumentEvaluatorStackCallbacks = {},
	) {
		this.authoringDoc = initialDoc;
		this.preOverrideDoc = initialDoc;
		this.evaluatedDoc = initialDoc;
	}

	public getAuthoringDocument(): Document {
		return this.authoringDoc;
	}

	// lint-unused-ignore: lets tests read the state
	public getEvaluatedDocument(): Document {
		return this.evaluatedDoc;
	}

	/**
	 * Returns the document state below the element-override overlay
	 * (Authoring + registered evaluators). Tools read this so an active tool's
	 * own uncommitted override never echoes back as its base geometry.
	 */
	public getPreOverrideDocument(): Document {
		return this.preOverrideDoc;
	}

	public getVolatileIds(): ReadonlySet<string> {
		return this.volatileIds;
	}

	public getTransientElements(): ReadonlyMap<string, TransientElementEntry> {
		return this.transientElements;
	}

	public addEvaluator(evaluator: DocumentEvaluator): DocumentEvaluatorHandle {
		const id = this.nextStageId++;
		const priority = evaluator.priority ?? HOST_EVALUATOR_PRIORITY;
		const entry: StageEntry = {
			id,
			priority,
			evaluator,
			inputDoc: this.authoringDoc,
			outputDoc: this.authoringDoc,
			transientElements: EMPTY_TRANSIENT_MAP,
			volatileIds: EMPTY_VOLATILE_SET,
		};

		let insertIdx = this.stages.length;
		for (let i = 0; i < this.stages.length; i++) {
			if (this.stages[i].priority > priority) {
				insertIdx = i;
				break;
			}
		}
		this.stages.splice(insertIdx, 0, entry);
		this.recomputeStagesAndNotify(insertIdx);

		let disposed = false;
		return {
			invalidate: () => {
				if (disposed) return;
				const idx = this.stages.findIndex((s) => s.id === id);
				if (idx === -1) return;
				this.recomputeStagesAndNotify(idx);
			},
			dispose: () => {
				if (disposed) return;
				disposed = true;
				const idx = this.stages.findIndex((s) => s.id === id);
				if (idx === -1) return;
				this.stages.splice(idx, 1);
				this.recomputeStagesAndNotify(idx);
			},
		};
	}

	// --- Built-in existing-element override overlay ---

	public hasElementOverride(elementId: string): boolean {
		return this.elementOverrides.has(elementId);
	}

	public setElementOverride(element: AnyArtObject): void {
		const elementId = element.id;
		const prev = this.elementOverrides.get(elementId);
		if (prev === element && !this.silentDroppedOverrideIds.has(elementId)) {
			return;
		}
		this.elementOverrides.set(elementId, element);
		const candidateIds = this.consumeSilentDropsWith([elementId]);
		this.recomputeOverrideOverlayAndNotify(candidateIds);
	}

	public setElementOverrides(elements: Iterable<AnyArtObject>): void {
		const touched: string[] = [];
		for (const element of elements) {
			const id = element.id;
			if (
				this.elementOverrides.get(id) === element &&
				!this.silentDroppedOverrideIds.has(id)
			) {
				continue;
			}
			this.elementOverrides.set(id, element);
			touched.push(id);
		}
		if (touched.length === 0 && this.silentDroppedOverrideIds.size === 0) {
			return;
		}
		const candidateIds = this.consumeSilentDropsWith(touched);
		this.recomputeOverrideOverlayAndNotify(candidateIds);
	}

	public clearElementOverride(elementId: string): boolean {
		const removed = this.elementOverrides.delete(elementId);
		if (!removed && !this.silentDroppedOverrideIds.has(elementId)) return false;
		const candidateIds = this.consumeSilentDropsWith([elementId]);
		this.recomputeOverrideOverlayAndNotify(candidateIds);
		return removed;
	}

	public clearElementOverrides(elementIds: Iterable<string>): boolean {
		const removedIds: string[] = [];
		for (const id of elementIds) {
			if (this.elementOverrides.delete(id)) {
				removedIds.push(id);
			}
		}
		if (removedIds.length === 0 && this.silentDroppedOverrideIds.size === 0) {
			return false;
		}
		const candidateIds = this.consumeSilentDropsWith(removedIds);
		this.recomputeOverrideOverlayAndNotify(candidateIds);
		return removedIds.length > 0;
	}

	public clearAllElementOverrides(): boolean {
		if (
			this.elementOverrides.size === 0 &&
			this.silentDroppedOverrideIds.size === 0
		) {
			return false;
		}
		const removedIds = [...this.elementOverrides.keys()];
		this.elementOverrides.clear();
		const candidateIds = this.consumeSilentDropsWith(removedIds);
		this.recomputeOverrideOverlayAndNotify(candidateIds);
		return removedIds.length > 0;
	}

	/**
	 * Drops element overrides immediately before a synchronous commit to Yjs so
	 * the authoring delta transitions directly from override -> committed in a
	 * single pass, flushing any silent drops in `finally` if the commit was
	 * intercepted or skipped.
	 */
	public commitDroppingElementOverrides<T>(
		elementIds: Iterable<string>,
		fn: () => T,
	): T {
		for (const id of elementIds) {
			if (this.elementOverrides.delete(id)) {
				this.silentDroppedOverrideIds.add(id);
			}
		}
		try {
			return fn();
		} finally {
			if (this.silentDroppedOverrideIds.size > 0) {
				const candidateIds = this.consumeSilentDropsWith([]);
				this.recomputeOverrideOverlayAndNotify(candidateIds);
			}
		}
	}

	// --- Authoring document updates (called from YjsProvider sync hooks) ---

	public setAuthoringDocument(doc: Document): Document {
		this.authoringDoc = doc;
		this.silentDroppedOverrideIds.clear();
		if (this.elementOverrides.size > 0) {
			for (const id of [...this.elementOverrides.keys()]) {
				if (!(id in doc.objects)) {
					this.elementOverrides.delete(id);
				}
			}
		}
		this.recomputeStagesFrom(0);
		return this.evaluatedDoc;
	}

	public setAuthoringArtboards(
		artboards: Artboard[],
	): EvaluatedChangeNotification {
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		const prevTransient = this.transientElements;
		this.authoringDoc = {
			...this.authoringDoc,
			artboards,
		};
		this.recomputeStagesFrom(0);
		return buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			prevTransient,
			this.evaluatedDoc,
			this.volatileIds,
			this.transientElements,
			false,
			true,
		);
	}

	public setAuthoringLayers(
		layerNodes: Record<string, LayerNode>,
		layerTree: Document["layerTree"],
	): EvaluatedChangeNotification {
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		const prevTransient = this.transientElements;
		this.authoringDoc = {
			...this.authoringDoc,
			layerNodes,
			layerTree,
		};
		this.recomputeStagesFrom(0);
		return buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			prevTransient,
			this.evaluatedDoc,
			this.volatileIds,
			this.transientElements,
			false,
			false,
			true,
		);
	}

	public applyAuthoringObjectsDelta(
		incomingDelta: ObjectsChangeDelta,
	): EvaluatedChangeNotification {
		const prevAuthoring = this.authoringDoc;
		const prevPreOverride = this.preOverrideDoc;
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		const prevTransient = this.transientElements;
		const hadOverrideOverlay =
			this.elementOverrides.size > 0 || this.silentDroppedOverrideIds.size > 0;

		const authoringDelta: ObjectsChangeDelta = {
			...incomingDelta,
			updated: new Map(
				incomingDelta.updated
					.entries()
					.map(([id, element]) => [
						id,
						id in prevAuthoring.objects
							? replaceEqualPropertiesWithPrevious(
									prevAuthoring.objects[id],
									element,
								)
							: element,
					]),
			),
		};
		const nextAuthoringObjects = createNullProtoRecord(
			this.authoringDoc.objects,
		);
		for (const [id, obj] of authoringDelta.added) {
			nextAuthoringObjects[id] = obj;
		}
		for (const [id, obj] of authoringDelta.updated) {
			nextAuthoringObjects[id] = obj;
		}
		for (const id of authoringDelta.deleted) {
			delete nextAuthoringObjects[id];
			this.elementOverrides.delete(id);
		}
		this.authoringDoc = {
			...this.authoringDoc,
			objects: nextAuthoringObjects,
		};

		const silentDrops = this.consumeSilentDropsWith([]);
		this.recomputeStagesFrom(0);
		const transientChanged = this.transientElements !== prevTransient;

		// Fast O(M) path when no stage rewrites document objects/layers/artboards
		// (including when active stages only emit transientElements).
		if (
			prevPreOverride === prevAuthoring &&
			this.preOverrideDoc === this.authoringDoc
		) {
			if (!hadOverrideOverlay && this.elementOverrides.size === 0) {
				const hasObjectChanges =
					authoringDelta.added.size > 0 ||
					authoringDelta.updated.size > 0 ||
					authoringDelta.deleted.size > 0;
				return {
					evaluatedDoc: this.evaluatedDoc,
					delta: authoringDelta,
					hasObjectChanges,
					transformOnly: isDeltaTransformOnly(
						authoringDelta,
						prevEvaluated.objects,
					),
					previousLayerNodes: null,
					layerTreeChanged: false,
					artboardsChanged: false,
					volatileChanged: !setsEqual(prevVolatile, this.volatileIds),
					transientChanged,
					isElementOverrideOnly: false,
				};
			}

			const candidateIds = new Set<string>([
				...authoringDelta.added.keys(),
				...authoringDelta.updated.keys(),
				...authoringDelta.deleted,
				...silentDrops,
			]);
			const { delta, hasChanges, transformOnly } = diffObjectsForIds(
				prevEvaluated.objects,
				this.evaluatedDoc.objects,
				candidateIds,
			);
			return {
				evaluatedDoc: this.evaluatedDoc,
				delta,
				hasObjectChanges: hasChanges,
				transformOnly,
				previousLayerNodes: null,
				layerTreeChanged: false,
				artboardsChanged: false,
				volatileChanged: !setsEqual(prevVolatile, this.volatileIds),
				transientChanged,
				isElementOverrideOnly: false,
			};
		}

		return buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			prevTransient,
			this.evaluatedDoc,
			this.volatileIds,
			this.transientElements,
			false,
		);
	}

	// --- Reverse pipeline: mutation interception (top -> bottom) ---

	public interceptMutation(
		elementId: string,
		updates: Partial<AnyArtObject>,
	): Partial<AnyArtObject> | null {
		if (!updates || Object.keys(updates).length === 0) {
			return null;
		}
		if (this.stages.length === 0) {
			return updates;
		}

		const authoringElement = this.authoringDoc.objects[elementId];
		let current: Partial<AnyArtObject> | null = updates;
		for (let i = this.stages.length - 1; i >= 0; i--) {
			const stage = this.stages[i];
			const interceptor = stage.evaluator.mutationInterceptor;
			if (!interceptor) continue;

			const evaluatedElement = stage.outputDoc.objects[elementId];
			if (!evaluatedElement) continue;
			const inputElement =
				stage.inputDoc.objects[elementId] ?? evaluatedElement;

			try {
				current = interceptor({
					elementId,
					authoringElement: authoringElement ?? inputElement,
					inputElement,
					evaluatedElement,
					updates: current,
				});
			} catch (error) {
				console.error("DocumentEvaluator mutationInterceptor failed:", error);
			}
			if (!current || Object.keys(current).length === 0) {
				return null;
			}
		}

		// Block virtual elements injected by an evaluator stage while letting
		// elements newly added in the current Y.Doc transaction pass through.
		if (!authoringElement && elementId in this.preOverrideDoc.objects) {
			return null;
		}

		return current;
	}

	// --- Private helpers ---

	private consumeSilentDropsWith(extraIds: readonly string[]): Set<string> {
		if (this.silentDroppedOverrideIds.size === 0) {
			return new Set(extraIds);
		}
		const merged = new Set(this.silentDroppedOverrideIds);
		this.silentDroppedOverrideIds.clear();
		for (const id of extraIds) merged.add(id);
		return merged;
	}

	private recomputeOverrideOverlayAndNotify(
		candidateIds: ReadonlySet<string>,
	): void {
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		this.applyOverrideOverlay();

		const { delta, hasChanges, transformOnly } = diffObjectsForIds(
			prevEvaluated.objects,
			this.evaluatedDoc.objects,
			candidateIds,
		);
		const volatileChanged = !setsEqual(prevVolatile, this.volatileIds);
		if (!hasChanges && !volatileChanged) return;

		this.callbacks.onEvaluatedChange?.({
			evaluatedDoc: this.evaluatedDoc,
			delta,
			hasObjectChanges: hasChanges,
			transformOnly,
			previousLayerNodes: null,
			layerTreeChanged: false,
			artboardsChanged: false,
			volatileChanged,
			transientChanged: false,
			isElementOverrideOnly: true,
		});
	}

	private recomputeStagesAndNotify(startIndex: number): void {
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		const prevTransient = this.transientElements;
		this.silentDroppedOverrideIds.clear();
		this.recomputeStagesFrom(startIndex);

		const notification = buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			prevTransient,
			this.evaluatedDoc,
			this.volatileIds,
			this.transientElements,
			false,
		);
		if (
			!notification.hasObjectChanges &&
			notification.previousLayerNodes === null &&
			!notification.layerTreeChanged &&
			!notification.artboardsChanged &&
			!notification.volatileChanged &&
			!notification.transientChanged
		) {
			return;
		}
		this.callbacks.onEvaluatedChange?.(notification);
	}

	private recomputeStagesFrom(startIndex: number): void {
		if (this.stages.length === 0) {
			this.preOverrideDoc = this.authoringDoc;
			this.stagesVolatileIds = EMPTY_VOLATILE_SET;
			this.transientElements = EMPTY_TRANSIENT_MAP;
			this.applyOverrideOverlay();
			return;
		}

		const clampedStart = Math.max(0, Math.min(startIndex, this.stages.length));
		let runningDoc =
			clampedStart === 0
				? this.authoringDoc
				: this.stages[clampedStart - 1].outputDoc;

		for (let i = clampedStart; i < this.stages.length; i++) {
			const stage = this.stages[i];
			stage.inputDoc = runningDoc;
			let patch: DocumentEvaluationPatch | null = null;
			try {
				patch = stage.evaluator.evaluate(runningDoc);
			} catch (error) {
				console.error("DocumentEvaluator evaluate failed:", error);
			}
			stage.transientElements =
				patch?.transientElements && patch.transientElements.size > 0
					? new Map(patch.transientElements)
					: EMPTY_TRANSIENT_MAP;
			stage.volatileIds =
				patch?.volatileIds && patch.volatileIds.size > 0
					? patch.volatileIds
					: EMPTY_VOLATILE_SET;
			stage.outputDoc = applyEvaluationPatch(runningDoc, patch);
			runningDoc = stage.outputDoc;
		}

		this.preOverrideDoc = runningDoc;
		this.stagesVolatileIds = mergeStageVolatileSets(this.stages);
		const mergedTransients = mergeStageTransientMaps(this.stages);
		if (!transientMapsEqual(this.transientElements, mergedTransients)) {
			this.transientElements = mergedTransients;
		}
		this.applyOverrideOverlay();
	}

	private applyOverrideOverlay(): void {
		const baseDoc = this.preOverrideDoc;
		if (this.elementOverrides.size === 0) {
			this.evaluatedDoc = baseDoc;
			this.volatileIds = this.stagesVolatileIds;
			return;
		}

		const nextObjects = overrideObjectsRecord(
			baseDoc.objects,
			this.elementOverrides,
		);
		this.evaluatedDoc =
			nextObjects !== baseDoc.objects
				? { ...baseDoc, objects: nextObjects }
				: baseDoc;
		this.volatileIds = mergeVolatileSets([
			this.stagesVolatileIds,
			new Set(this.elementOverrides.keys()),
		]);
	}
}

// 3. Helper functions

function buildEvaluatedChangeNotification(
	prevEvaluated: Document,
	prevVolatile: ReadonlySet<string>,
	prevTransient: ReadonlyMap<string, TransientElementEntry>,
	nextEvaluated: Document,
	nextVolatile: ReadonlySet<string>,
	nextTransient: ReadonlyMap<string, TransientElementEntry>,
	isElementOverrideOnly: boolean,
	forceArtboardsChanged = false,
	forceLayersChanged = false,
): EvaluatedChangeNotification {
	const { delta, hasChanges, transformOnly } = diffObjectsRecords(
		prevEvaluated.objects,
		nextEvaluated.objects,
	);
	const layersChanged =
		forceLayersChanged || prevEvaluated.layerNodes !== nextEvaluated.layerNodes;
	const layerTreeChanged =
		forceLayersChanged || prevEvaluated.layerTree !== nextEvaluated.layerTree;
	const artboardsChanged =
		forceArtboardsChanged ||
		prevEvaluated.artboards !== nextEvaluated.artboards;
	const volatileChanged = !setsEqual(prevVolatile, nextVolatile);
	const transientChanged = prevTransient !== nextTransient;

	return {
		evaluatedDoc: nextEvaluated,
		delta,
		hasObjectChanges: hasChanges,
		transformOnly,
		previousLayerNodes: layersChanged ? prevEvaluated.layerNodes : null,
		layerTreeChanged,
		artboardsChanged,
		volatileChanged,
		transientChanged,
		isElementOverrideOnly,
	};
}

function overrideObjectsRecord(
	baseObjects: Record<string, AnyArtObject>,
	overrides: ReadonlyMap<string, AnyArtObject>,
): Record<string, AnyArtObject> {
	if (overrides.size === 0) return baseObjects;
	let mutated: Record<string, AnyArtObject> | null = null;
	for (const [id, obj] of overrides) {
		if (baseObjects[id] === obj) continue;
		mutated ??= createNullProtoRecord(baseObjects);
		mutated[id] = obj;
	}
	return mutated ?? baseObjects;
}

function applyEvaluationPatch(
	inputDoc: Document,
	patch: DocumentEvaluationPatch | null,
): Document {
	if (!patch) return inputDoc;

	const nextObjects = patch.objects
		? overrideObjectsRecord(inputDoc.objects, patch.objects)
		: inputDoc.objects;
	const nextLayerNodes =
		patch.layerNodes && patch.layerNodes !== inputDoc.layerNodes
			? Object.getPrototypeOf(patch.layerNodes) === null
				? patch.layerNodes
				: createNullProtoRecord(patch.layerNodes)
			: inputDoc.layerNodes;
	const nextArtboards =
		patch.artboards && patch.artboards !== inputDoc.artboards
			? patch.artboards
			: inputDoc.artboards;

	if (
		nextObjects === inputDoc.objects &&
		nextLayerNodes === inputDoc.layerNodes &&
		nextArtboards === inputDoc.artboards
	) {
		return inputDoc;
	}

	return {
		...inputDoc,
		objects: nextObjects,
		layerNodes: nextLayerNodes,
		artboards: nextArtboards,
	};
}

function mergeStageTransientMaps(
	stages: readonly StageEntry[],
): ReadonlyMap<string, TransientElementEntry> {
	let single: ReadonlyMap<string, TransientElementEntry> | null = null;
	let merged: Map<string, TransientElementEntry> | null = null;

	for (const stage of stages) {
		const map = stage.transientElements;
		if (map.size === 0) continue;
		if (!single && !merged) {
			single = map;
		} else {
			merged ??= new Map(single ?? []);
			single = null;
			for (const [id, entry] of map) merged.set(id, entry);
		}
	}

	return merged ?? single ?? EMPTY_TRANSIENT_MAP;
}

function transientMapsEqual(
	a: ReadonlyMap<string, TransientElementEntry>,
	b: ReadonlyMap<string, TransientElementEntry>,
): boolean {
	if (a === b) return true;
	if (a.size !== b.size) return false;
	for (const [id, entryA] of a) {
		const entryB = b.get(id);
		if (
			!entryB ||
			entryA.layerId !== entryB.layerId ||
			entryA.element !== entryB.element ||
			entryA.topLevel !== entryB.topLevel
		) {
			return false;
		}
	}
	return true;
}

function mergeStageVolatileSets(
	stages: readonly StageEntry[],
): ReadonlySet<string> {
	return mergeVolatileSets(stages.map((s) => s.volatileIds));
}

function mergeVolatileSets(
	sets: Iterable<ReadonlySet<string>>,
): ReadonlySet<string> {
	let single: ReadonlySet<string> | null = null;
	let merged: Set<string> | null = null;

	for (const set of sets) {
		if (set.size === 0) continue;
		if (!single && !merged) {
			single = set;
		} else {
			merged ??= new Set(single ?? []);
			single = null;
			for (const id of set) merged.add(id);
		}
	}

	return merged ?? single ?? EMPTY_VOLATILE_SET;
}

function diffObjectsForIds(
	prevObjects: Readonly<Record<string, AnyArtObject>>,
	nextObjects: Readonly<Record<string, AnyArtObject>>,
	candidateIds: ReadonlySet<string>,
): {
	delta: ObjectsChangeDelta;
	hasChanges: boolean;
	transformOnly: boolean;
} {
	const added = new Map<string, AnyArtObject>();
	const updated = new Map<string, AnyArtObject>();
	const deleted = new Set<string>();

	if (prevObjects !== nextObjects) {
		for (const id of candidateIds) {
			classifyObjectDiff(id, prevObjects, nextObjects, added, updated, deleted);
		}
	}

	return finalizeObjectsDiff(added, updated, deleted, prevObjects);
}

function diffObjectsRecords(
	prevObjects: Readonly<Record<string, AnyArtObject>>,
	nextObjects: Readonly<Record<string, AnyArtObject>>,
): {
	delta: ObjectsChangeDelta;
	hasChanges: boolean;
	transformOnly: boolean;
} {
	const added = new Map<string, AnyArtObject>();
	const updated = new Map<string, AnyArtObject>();
	const deleted = new Set<string>();

	if (prevObjects !== nextObjects) {
		for (const id of Object.keys(nextObjects)) {
			classifyObjectDiff(id, prevObjects, nextObjects, added, updated, deleted);
		}
		for (const id of Object.keys(prevObjects)) {
			if (!(id in nextObjects)) {
				deleted.add(id);
			}
		}
	}

	return finalizeObjectsDiff(added, updated, deleted, prevObjects);
}

function classifyObjectDiff(
	id: string,
	prevObjects: Readonly<Record<string, AnyArtObject>>,
	nextObjects: Readonly<Record<string, AnyArtObject>>,
	added: Map<string, AnyArtObject>,
	updated: Map<string, AnyArtObject>,
	deleted: Set<string>,
): void {
	const prevObj = prevObjects[id];
	const nextObj = nextObjects[id];
	if (!prevObj && nextObj) {
		added.set(id, nextObj);
	} else if (prevObj && !nextObj) {
		deleted.add(id);
	} else if (prevObj && nextObj && prevObj !== nextObj) {
		updated.set(id, nextObj);
	}
}

function finalizeObjectsDiff(
	added: Map<string, AnyArtObject>,
	updated: Map<string, AnyArtObject>,
	deleted: Set<string>,
	prevObjects: Readonly<Record<string, AnyArtObject>>,
): {
	delta: ObjectsChangeDelta;
	hasChanges: boolean;
	transformOnly: boolean;
} {
	const delta: ObjectsChangeDelta = { added, updated, deleted };
	const hasChanges = added.size > 0 || updated.size > 0 || deleted.size > 0;
	return {
		delta,
		hasChanges,
		transformOnly: isDeltaTransformOnly(delta, prevObjects),
	};
}

function isDeltaTransformOnly(
	delta: ObjectsChangeDelta,
	prevObjects: Readonly<Record<string, AnyArtObject>>,
): boolean {
	if (
		delta.added.size > 0 ||
		delta.deleted.size > 0 ||
		delta.updated.size === 0
	) {
		return false;
	}
	for (const [id, nextObj] of delta.updated) {
		const prevObj = prevObjects[id];
		if (!prevObj || !isObjectTransformOnlyChange(prevObj, nextObj)) {
			return false;
		}
	}
	return true;
}

function isObjectTransformOnlyChange(
	prevObj: AnyArtObject,
	nextObj: AnyArtObject,
): boolean {
	if (prevObj.type !== nextObj.type) return false;
	const prevRec = prevObj as unknown as Record<string, unknown>;
	const nextRec = nextObj as unknown as Record<string, unknown>;
	const prevKeys = Object.keys(prevRec);
	const nextKeys = Object.keys(nextRec);
	if (prevKeys.length !== nextKeys.length) return false;

	for (const key of nextKeys) {
		if (key === "transform") continue;
		if (prevRec[key] !== nextRec[key]) return false;
	}
	return prevObj.transform !== nextObj.transform;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a === b) return true;
	if (a.size !== b.size) return false;
	for (const item of a) {
		if (!b.has(item)) return false;
	}
	return true;
}
