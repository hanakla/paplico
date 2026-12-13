import type { AnyArtObject, Artboard, Document, LayerNode } from "../schema";
import { createNullProtoRecord } from "../utils/lang";
import type { ObjectsChangeDelta } from "./objectsChangeDelta";

// 1. Main types and interfaces

export const HOST_EVALUATOR_PRIORITY = 0;
export const SESSION_EVALUATOR_PRIORITY = 100;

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
	readonly isToolPreviewOnly: boolean;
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
	volatileIds: ReadonlySet<string>;
}

const EMPTY_VOLATILE_SET: ReadonlySet<string> = new Set();

// 2. Main class

export class DocumentEvaluatorStack {
	private authoringDoc: Document;
	/** Output of the highest external/session stage (below `toolPreviews`). */
	private preToolPreviewDoc: Document;
	private stagesVolatileIds: ReadonlySet<string> = EMPTY_VOLATILE_SET;
	private evaluatedDoc: Document;
	private volatileIds: ReadonlySet<string> = EMPTY_VOLATILE_SET;
	private stages: StageEntry[] = [];
	private nextStageId = 1;

	/** Dedicated top-of-stack overlay for uncommitted tool drag previews. */
	private readonly toolPreviews = new Map<string, AnyArtObject>();
	private readonly silentDroppedToolIds = new Set<string>();

	public constructor(
		initialDoc: Document,
		private readonly callbacks: DocumentEvaluatorStackCallbacks = {},
	) {
		this.authoringDoc = initialDoc;
		this.preToolPreviewDoc = initialDoc;
		this.evaluatedDoc = initialDoc;
	}

	public getAuthoringDocument(): Document {
		return this.authoringDoc;
	}

	public getEvaluatedDocument(): Document {
		return this.evaluatedDoc;
	}

	/**
	 * Returns the document state below the internal tool-preview overlay
	 * (Authoring + Host/Session evaluators). Tools read this so an active tool's
	 * own uncommitted drag preview never echoes back as its base geometry.
	 */
	public getPreToolPreviewDocument(): Document {
		return this.preToolPreviewDoc;
	}

	public getVolatileIds(): ReadonlySet<string> {
		return this.volatileIds;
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

	// --- Built-in tool preview overlay (replaces legacy elementOverrides) ---

	public hasToolPreview(elementId: string): boolean {
		return this.toolPreviews.has(elementId);
	}

	public setToolPreview(elementId: string, element: AnyArtObject): void {
		const prev = this.toolPreviews.get(elementId);
		if (prev === element && !this.silentDroppedToolIds.has(elementId)) return;
		this.toolPreviews.set(elementId, element);
		const candidateIds = this.consumeSilentDropsWith([elementId]);
		this.recomputeToolOverlayAndNotify(candidateIds);
	}

	public setToolPreviews(
		entries: Iterable<readonly [string, AnyArtObject]>,
	): void {
		const touched: string[] = [];
		for (const [id, element] of entries) {
			if (
				this.toolPreviews.get(id) === element &&
				!this.silentDroppedToolIds.has(id)
			) {
				continue;
			}
			this.toolPreviews.set(id, element);
			touched.push(id);
		}
		if (touched.length === 0 && this.silentDroppedToolIds.size === 0) return;
		const candidateIds = this.consumeSilentDropsWith(touched);
		this.recomputeToolOverlayAndNotify(candidateIds);
	}

	public clearToolPreview(elementId: string): boolean {
		const removed = this.toolPreviews.delete(elementId);
		if (!removed && !this.silentDroppedToolIds.has(elementId)) return false;
		const candidateIds = this.consumeSilentDropsWith([elementId]);
		this.recomputeToolOverlayAndNotify(candidateIds);
		return removed;
	}

	public clearToolPreviews(elementIds: Iterable<string>): boolean {
		const removedIds: string[] = [];
		for (const id of elementIds) {
			if (this.toolPreviews.delete(id)) {
				removedIds.push(id);
			}
		}
		if (removedIds.length === 0 && this.silentDroppedToolIds.size === 0) {
			return false;
		}
		const candidateIds = this.consumeSilentDropsWith(removedIds);
		this.recomputeToolOverlayAndNotify(candidateIds);
		return removedIds.length > 0;
	}

	public clearAllToolPreviews(): boolean {
		if (this.toolPreviews.size === 0 && this.silentDroppedToolIds.size === 0) {
			return false;
		}
		const removedIds = [...this.toolPreviews.keys()];
		this.toolPreviews.clear();
		const candidateIds = this.consumeSilentDropsWith(removedIds);
		this.recomputeToolOverlayAndNotify(candidateIds);
		return removedIds.length > 0;
	}

	/**
	 * Drops tool preview entries immediately before a synchronous commit to Yjs
	 * so the authoring delta transitions directly from preview -> committed in a
	 * single pass, flushing any silent drops in `finally` if the commit was
	 * intercepted or skipped.
	 */
	public commitWithDroppedToolPreviews<T>(
		elementIds: Iterable<string>,
		fn: () => T,
	): T {
		for (const id of elementIds) {
			if (this.toolPreviews.delete(id)) {
				this.silentDroppedToolIds.add(id);
			}
		}
		try {
			return fn();
		} finally {
			if (this.silentDroppedToolIds.size > 0) {
				const candidateIds = this.consumeSilentDropsWith([]);
				this.recomputeToolOverlayAndNotify(candidateIds);
			}
		}
	}

	// --- Authoring document updates (called from YjsProvider sync hooks) ---

	public setAuthoringDocument(doc: Document): Document {
		this.authoringDoc = doc;
		this.silentDroppedToolIds.clear();
		if (this.toolPreviews.size > 0) {
			for (const id of [...this.toolPreviews.keys()]) {
				if (!(id in doc.objects)) {
					this.toolPreviews.delete(id);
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
		this.authoringDoc = {
			...this.authoringDoc,
			artboards,
		};
		this.recomputeStagesFrom(0);
		return buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			this.evaluatedDoc,
			this.volatileIds,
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
		this.authoringDoc = {
			...this.authoringDoc,
			layerNodes,
			layerTree,
		};
		this.recomputeStagesFrom(0);
		return buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			this.evaluatedDoc,
			this.volatileIds,
			false,
			false,
			true,
		);
	}

	public applyAuthoringObjectsDelta(
		authoringDelta: ObjectsChangeDelta,
	): EvaluatedChangeNotification {
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		const hadToolOverlay =
			this.toolPreviews.size > 0 || this.silentDroppedToolIds.size > 0;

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
			this.toolPreviews.delete(id);
		}
		this.authoringDoc = {
			...this.authoringDoc,
			objects: nextAuthoringObjects,
		};

		const silentDrops = this.consumeSilentDropsWith([]);

		// Fast O(M) path when no external/session evaluators are stacked.
		if (this.stages.length === 0) {
			this.preToolPreviewDoc = this.authoringDoc;
			this.stagesVolatileIds = EMPTY_VOLATILE_SET;
			this.applyToolOverlay();

			if (!hadToolOverlay && this.toolPreviews.size === 0) {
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
					volatileChanged: false,
					isToolPreviewOnly: false,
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
				isToolPreviewOnly: false,
			};
		}

		this.recomputeStagesFrom(0);
		return buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			this.evaluatedDoc,
			this.volatileIds,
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
		if (!authoringElement && elementId in this.preToolPreviewDoc.objects) {
			return null;
		}

		return current;
	}

	// --- Private helpers ---

	private consumeSilentDropsWith(extraIds: readonly string[]): Set<string> {
		if (this.silentDroppedToolIds.size === 0) {
			return new Set(extraIds);
		}
		const merged = new Set(this.silentDroppedToolIds);
		this.silentDroppedToolIds.clear();
		for (const id of extraIds) merged.add(id);
		return merged;
	}

	private recomputeToolOverlayAndNotify(
		candidateIds: ReadonlySet<string>,
	): void {
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		this.applyToolOverlay();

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
			isToolPreviewOnly: true,
		});
	}

	private recomputeStagesAndNotify(startIndex: number): void {
		const prevEvaluated = this.evaluatedDoc;
		const prevVolatile = this.volatileIds;
		this.silentDroppedToolIds.clear();
		this.recomputeStagesFrom(startIndex);

		const notification = buildEvaluatedChangeNotification(
			prevEvaluated,
			prevVolatile,
			this.evaluatedDoc,
			this.volatileIds,
			false,
		);
		if (
			!notification.hasObjectChanges &&
			notification.previousLayerNodes === null &&
			!notification.layerTreeChanged &&
			!notification.artboardsChanged &&
			!notification.volatileChanged
		) {
			return;
		}
		this.callbacks.onEvaluatedChange?.(notification);
	}

	private recomputeStagesFrom(startIndex: number): void {
		if (this.stages.length === 0) {
			this.preToolPreviewDoc = this.authoringDoc;
			this.stagesVolatileIds = EMPTY_VOLATILE_SET;
			this.applyToolOverlay();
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
			stage.volatileIds =
				patch?.volatileIds && patch.volatileIds.size > 0
					? patch.volatileIds
					: EMPTY_VOLATILE_SET;
			stage.outputDoc = applyEvaluationPatch(runningDoc, patch);
			runningDoc = stage.outputDoc;
		}

		this.preToolPreviewDoc = runningDoc;
		this.stagesVolatileIds = mergeStageVolatileSets(this.stages);
		this.applyToolOverlay();
	}

	private applyToolOverlay(): void {
		const baseDoc = this.preToolPreviewDoc;
		if (this.toolPreviews.size === 0) {
			this.evaluatedDoc = baseDoc;
			this.volatileIds = this.stagesVolatileIds;
			return;
		}

		const nextObjects = overrideObjectsRecord(
			baseDoc.objects,
			this.toolPreviews,
		);
		this.evaluatedDoc =
			nextObjects !== baseDoc.objects
				? { ...baseDoc, objects: nextObjects }
				: baseDoc;
		this.volatileIds = mergeVolatileSets([
			this.stagesVolatileIds,
			new Set(this.toolPreviews.keys()),
		]);
	}
}

// 3. Helper functions

function buildEvaluatedChangeNotification(
	prevEvaluated: Document,
	prevVolatile: ReadonlySet<string>,
	nextEvaluated: Document,
	nextVolatile: ReadonlySet<string>,
	isToolPreviewOnly: boolean,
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

	return {
		evaluatedDoc: nextEvaluated,
		delta,
		hasObjectChanges: hasChanges,
		transformOnly,
		previousLayerNodes: layersChanged ? prevEvaluated.layerNodes : null,
		layerTreeChanged,
		artboardsChanged,
		volatileChanged,
		isToolPreviewOnly,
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
