import { resolveBrushRenderRequirements } from "../../../brush/access";
import { localAppearances } from "../../../document/appearancePresets";
import { getClipPathStrokeId } from "../../../document/clipPathStroke";
import { hasSameContent } from "../../../document/compareElements";
import { collectDrawableAppearances } from "../../../document/elementGeometry/appearancePasses";
import {
	classifyFilterHandler,
	type FilterCapabilities,
	type FilterCapabilityLookup,
} from "../../../document/elementGeometry/filterCapabilities";
import { planBoundsOf } from "../../../document/elementGeometry/filteredBounds";
import {
	filterGroupPassThroughChildren,
	groupPassThroughPreFilters,
	hasGroupPathUnion,
} from "../../../document/elementGeometry/groupGeometry";
import { withInheritedPreFilters } from "../../../document/elementGeometry/preFilters";
import { collectShownLayers } from "../../../document/layerTree";
import {
	type AnyArtObject,
	type BlendMode,
	type BoundingBox,
	type CompositionMode,
	type Document,
	type ElementTransform,
	type Filter,
	type Group,
	getContainerChildIds,
	hasGroupAppearances,
	isBlend,
	isFilterEnabled,
	isGroup,
	isIdentityTransform,
	isRepeat,
	type Layer,
	type RawRGBA,
	type RepeatObject,
	type StrokeAppearance,
	type Viewport,
} from "../../../schema";
import {
	calculateLocalElementBounds,
	type LocalBoundsCache,
} from "../../../utils/geometry/elementBounds";
import { calculateStrokeReach } from "../../../utils/geometry/measure/pathBounds";
import {
	boundsAlmostEqual,
	brandLocalBBox,
	expandBounds,
	unionBounds,
} from "../../../utils/geometry/primitives/box";
import {
	getVisibleWorldBounds,
	placeElement,
	transformBounds,
} from "../../../utils/geometry/space/coordinates";
import type {
	ChangedElements,
	FrameRequest,
	TransientElementEntry,
} from "../../types";
import {
	addReferencedDefIds,
	buildClipMaskKey,
	buildObjectMaskKey,
} from "../01_caches/cacheKeys";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import { MAX_ATLAS_SLOT_SIZE } from "../02_primitives/ColorBakeAtlas";
import type { FilterRenderer } from "../02_primitives/FilterRenderer";
import { hoistBlendKeyAppearances } from "../03_elements/drawBlend";
import {
	collectUsedDefIds,
	sortDefsByDependency,
	type UsedDefIds,
} from "./bakeDefs";
import {
	type ElementBakePlan,
	expandByFilters,
	planElementFilters,
} from "./bakeFilters";
import { paintsGroupShape } from "./groupAppearances";
import { computeSurfaceArea } from "./surfaces";

/** One mask texture the frame needs. */
export interface PlannedMaskBake {
	readonly maskKey: string;
	/** `silhouette`: the shape of a clip path. `appearance`: drawn objects. */
	readonly mode: "silhouette" | "appearance";
	readonly sourceIds: readonly string[];
	/** World area that the masked elements paint. */
	readonly coverBounds: BoundingBox;
	/** Nodes drawn into an `appearance` mask. */
	readonly contentNodes: readonly StaticDrawNode[];
	/** Def whose content the mask is used in, null for any other place. */
	readonly defId: string | null;
	/** Whether the masked elements are drawn outside the view as well. */
	readonly ignoresView: boolean;
}

/** One mask multiplied into a node when it is drawn. */
export interface NodeMask {
	readonly maskKey: string;
	readonly inverted: boolean;
}

export type StaticDrawNode =
	| {
			readonly kind: "element";
			readonly nodeIndex: number;
			readonly elementId: string;
			readonly backdropSampleDistance: number;
			readonly hasBackdropDependency: boolean;
			readonly dependencyIds: readonly string[];
	  }
	| {
			readonly kind: "container";
			readonly nodeIndex: number;
			readonly groupId: string;
			readonly requiresIsolation: boolean;
			/** Whether something other than a clip path isolates the group. */
			readonly isolatesBeyondClip: boolean;
			readonly knockout: boolean;
			readonly backdropSampleDistance: number;
			readonly hasBackdropDependency: boolean;
			readonly dependencyIds: readonly string[];
			readonly children: readonly StaticDrawNode[];
	  };

export const DrawNodeMode = {
	Hidden: 0,
	Inline: 1,
	/** Drawn from a texture that is made first: a filtered node or a repeat. */
	PrebakedSurface: 2,
	OnDemandSurface: 3,
	/** Drawn from the picture beneath it, whose pass has to end first. */
	BackdropBreak: 4,
} as const;

export type DrawNodeModeValue =
	(typeof DrawNodeMode)[keyof typeof DrawNodeMode];

export interface PlannedLayerSlice {
	readonly layerId: string;
	readonly opacity: number;
	readonly blendMode: BlendMode;
	readonly rootStartIndex: number;
	readonly rootEndIndex: number;
	/** Whether an element of the layer composites other than normally. */
	readonly hasCompositionMode: boolean;
	readonly requiresLayerIsolation: boolean;
}

/**
 * The draw nodes of one source, with what is known of each before anything is
 * culled. The document has one table and the transient elements have another,
 * whose node indices go on where those of the document end. An array by node
 * holds the node `nodeIndex` at `nodeIndex - baseNodeIndex`, while the node
 * indices stored in it count from the start of the document.
 */
export interface DrawNodeTable {
	readonly baseNodeIndex: number;
	readonly nodesByIndex: readonly StaticDrawNode[];
	/** Transform slot of each node, which `DocumentCaches` never changes. */
	readonly transformSlotByNode: Uint32Array;
	readonly nodeIndexById: ReadonlyMap<string, number>;
	/** Every object that a node of the table can be drawn from. */
	readonly elementsMap: ReadonlyMap<string, AnyArtObject>;
	/** Flat `[minX, minY, maxX, maxY]` per node (`NaN` at its start when empty). */
	readonly expandedWorldBoundsByNode: Float32Array;
	/** Index of the last descendant of each node, or of the node itself. */
	readonly subtreeEndByNode: Uint32Array;
	/** Container of each node, `-1` for none. */
	readonly parentNodeByNode: Int32Array;
	/** Clip path strokes, which are drawn over their clip group and are not document objects. */
	readonly clipStrokesByNode: ReadonlyMap<number, AnyArtObject>;
	/** The defs that an object of the source is painted with. */
	readonly usedDefIds: UsedDefIds;
	/** Content of the used defs. It is never culled. */
	readonly defContentById: ReadonlyMap<string, readonly StaticDrawNode[]>;
	/** Sources of each repeat, where they are stored. They are never culled. */
	readonly repeatSourcesById: ReadonlyMap<string, readonly StaticDrawNode[]>;
	/** Composed transform of the ancestors of each node, null for none. */
	readonly parentMatrixByNode: readonly (ElementTransform | null)[];
	/** Geometry filters that the groups above each node pass down to it. */
	readonly inheritedPreFiltersByNode: readonly (Filter[] | undefined)[];
	/** `DrawNodeMode` of each node before anything is culled. A node whose element
	 *  or something around it is not visible is `Hidden` and has no bounds. */
	readonly unculledDrawModeByNode: Uint8Array;
	/** 1 where drawing the node reads what lies beneath the surface it is in,
	 *  because of a blend or composition mode. */
	readonly containsBlendByNode: Uint8Array;
	/** Texts that run along a path, in draw order. */
	readonly axisTextNodes: readonly number[];
	readonly meshNodes: readonly number[];
	/** Nodes with a clip path or an object mask. */
	readonly maskedNodes: readonly MaskedNode[];
	readonly maskContentByOwner: ReadonlyMap<string, MaskContent>;
	/** Nodes of the table from this index on are not layer content. */
	readonly maskContentStartIndex: number;
	/** Nodes of the table from this index on are drawn into textures of their
	 *  own, whatever the view shows. */
	readonly detachedStartIndex: number;
}

/** The nodes of the evaluated document. Transient elements never change it. */
export interface DocumentPlanStructure extends DrawNodeTable {
	readonly rootNodes: readonly StaticDrawNode[];
	readonly layers: readonly PlannedLayerSlice[];
	readonly hasArtboards: boolean;
	readonly defaultClearColor: RawRGBA;
	/** Ids of all texts of the document, drawn or not. */
	readonly textIds: ReadonlySet<string>;
}

/**
 * The nodes of the transient elements, such as the preview of a stroke. An id
 * that the document holds as well always means the object of the document.
 */
export interface TransientPlan extends DrawNodeTable {
	/** Nodes to draw over the content of each layer. */
	readonly byLayer: ReadonlyMap<string, readonly StaticDrawNode[]>;
	/** Layers that need a surface of their own because of a transient element. */
	readonly isolatedLayerIds: ReadonlySet<string>;
}

/** How a node that is not simply drawn into the open pass is drawn. */
export interface NodeDrawPlan {
	/** The element with the geometry filters that its groups hand down. */
	readonly element: AnyArtObject;
	/** Masks of the node, in the order they apply. */
	readonly masks: readonly NodeMask[];
	/** Whether the node replaces what its group drew before it. */
	readonly isKnockedOut: boolean;
	/** How its filters are drawn. Null when it draws without a filter bake. */
	readonly filterPlan: ElementBakePlan | null;
	/** Whether the node is composited as one picture where no filter bake is. */
	readonly needsSurface: boolean;
	readonly blendMode: BlendMode;
	readonly compositionMode: CompositionMode;
	/** Whether something inside its surface blends with what lies beneath it. */
	readonly seesBackdrop: boolean;
	/** Whether the pass has to stop for the node anyway, because its picture or
	 *  the composite of it reads what lies beneath. */
	readonly readsBackdrop: boolean;
	/** The same for what its filters draw beneath it. */
	readonly underlayReadsBackdrop: boolean;
}

/** How a task is linked to the others in its queue. */
interface BakeTaskLinks {
	/** Index of the last task that reads the result, or `"main"` when the scene
	 *  itself shows it. The result is released after that. */
	readonly lastConsumer: number | "main";
	/** Index of the first task that belongs to this one. The tasks from there on
	 *  make what this one draws. */
	readonly firstTask: number;
	/** Where this task finds the result for each node that it draws. See
	 *  `ScenePlan.surfaceKeysByNode`. */
	readonly surfaceKeysByNode: ReadonlyMap<number, string>;
}

/** A task that makes the picture of one node. */
interface NodeBakeTask extends BakeTaskLinks {
	readonly surfaceKey: string;
	readonly nodeIndex: number;
	readonly element: AnyArtObject;
	/** World bounds of the picture. */
	readonly bounds: BoundingBox | null;
	/** The nodes that are drawn into the picture. */
	readonly nodes: readonly StaticDrawNode[];
}

export interface PlannedAtlasItem {
	readonly nodeIndex: number;
	readonly surfaceKey: string;
	readonly worldBounds: BoundingBox;
	/** The task that makes the surface when no page has room for it. */
	readonly ownSurface: Extract<
		BakeTask,
		{ kind: "bake-isolated-group" | "bake-isolated-element" }
	>;
}

/** One picture to make before something shows it. A task follows all tasks that
 *  make a part of its picture. */
export type BakeTask =
	| (BakeTaskLinks & { readonly kind: "bake-def"; readonly defId: string })
	| (BakeTaskLinks & {
			readonly kind: "bake-mask";
			readonly maskKey: string;
			/** Null for the clip path of a mesh, which no node shows. */
			readonly plan: PlannedMaskBake | null;
	  })
	| (BakeTaskLinks & {
			readonly kind: "bake-color-atlas";
			readonly items: readonly PlannedAtlasItem[];
	  })
	| (NodeBakeTask & { readonly kind: "bake-filter" })
	/** Draws the flat look of the element, and the solids with it. */
	| (NodeBakeTask & { readonly kind: "bake-solid3d" })
	| (NodeBakeTask & { readonly kind: "bake-isolated-group" })
	| (NodeBakeTask & { readonly kind: "bake-isolated-element" })
	| (NodeBakeTask & {
			readonly kind: "bake-repeat-source";
			readonly element: RepeatObject;
	  });

/**
 * What `planScene` decides about one render. `planKeptPictures` turns it into
 * the `PlacedScenePlan` that can be rendered.
 */
export interface ScenePlan {
	readonly structure: DocumentPlanStructure;
	readonly transient: TransientPlan;
	readonly viewport: Viewport;
	readonly cullBounds: BoundingBox | null;
	/** One mode per node of both tables. `0` (`DrawNodeMode.Hidden`) marks
	 *  culled nodes. */
	readonly drawModeByNode: Uint8Array;
	/** Every picture that is made before something shows it, each after the ones
	 *  that it is made from. */
	readonly bakeQueue: readonly BakeTask[];
	/** Where the scene finds the picture of a node. What the filters of a node draw
	 *  beneath it is a picture of its own, under `getUnderlayIndex`. */
	readonly surfaceKeysByNode: ReadonlyMap<number, string>;
	/** Mask of each node whose own fragment shader multiplies it. The masks of
	 *  other nodes are in `nodeDrawPlans`. */
	readonly inlineMaskKeysByNode: ReadonlyMap<number, string>;
	/** How each visible node is drawn that is more than a draw into the open
	 *  pass. What the node reads of the picture beneath it is left to
	 *  `prepareBackdropReads`. */
	readonly nodeDrawPlans: ReadonlyMap<number, NodeDrawPlan>;
	/** Geometry filters handed down to the nodes of the edited scope, which are
	 *  drawn without those of the groups around them. */
	readonly redrawnPreFiltersByNode: ReadonlyMap<number, Filter[] | undefined>;
	/** What differs when nodes are drawn again over the dimmed picture without the
	 *  groups around them: the isolated element, the stroke of the clip path of the
	 *  edited group, and the children of an edited group that a repeat copies. Null
	 *  when nothing does. */
	readonly isolatedRedraw: Pick<
		ScenePlan,
		"nodeDrawPlans" | "redrawnPreFiltersByNode"
	> | null;
}

export interface ResolveStructureOptions {
	readonly changedElements?: ChangedElements | null;
	/**
	 * Whether the structure built from the same `document.objects` is still
	 * valid. Pass `false` when the objects may have been edited in place.
	 * Default: `true`.
	 */
	readonly reuseStructure?: boolean;
	readonly filterLookup?: FilterCapabilityLookup | null;
	readonly localBoundsCache?: LocalBoundsCache;
}

export interface PlanSceneOptions {
	readonly targetSize?: { readonly width: number; readonly height: number };
	/**
	 * Explicit world-space cull AABB:
	 * - `undefined`: derive from `viewport` + `targetSize` (or skip culling when `targetSize` is omitted)
	 * - `null`: disable culling and draw the entire visible hierarchy
	 * - `BoundingBox`: cull against the provided world rectangle
	 */
	readonly cullBounds?: BoundingBox | null;
	readonly filterLookup?: FilterCapabilityLookup | null;
	readonly drawModeBuffer?: Uint8Array;
	readonly elementFilter?: ReadonlySet<string>;
	readonly previewedElementIds?: ReadonlySet<string>;
	/** Bounds of the elements, as far as they are known. */
	readonly localBoundsCache?: LocalBoundsCache;
	/** Without them no filter bake is planned. */
	readonly filterHandlers?: Pick<FilterRenderer, "getHandler">;
	/** Element or layer whose content is drawn over a dimmed picture without it. */
	readonly redrawnScopeId?: string;
	/** Element that is drawn again on its own over the dimmed picture. */
	readonly isolatedElementId?: string | null;
	/** Group that is edited from inside. Its children are drawn without what it
	 *  does to them, so none of them takes over its clip. */
	readonly editedGroupId?: string;
}

interface MutableStructureRecord extends DocumentPlanStructure {
	objectsRef: Document["objects"];
	/** An update replaces the array, which others may still hold. */
	expandedWorldBoundsByNode: Float32Array;
	/** Which presets the elements were expanded with. */
	readonly presetsRevision: number;
	layerTreeRef: Document["layerTree"];
	layerNodesRef: Document["layerNodes"];
	artboardsLen: number;
	/** An update replaces the array, which others may still hold. */
	layers: readonly PlannedLayerSlice[];
	readonly rootNodes: StaticDrawNode[];
	readonly nodesByIndex: StaticDrawNode[];
	readonly elementsMap: Map<string, AnyArtObject>;
	readonly parentMatrixByNode: Array<ElementTransform | null>;
	/** 1 where the group, mask owner or repeat that a node belongs to is hidden. */
	readonly insideHiddenByNode: Uint8Array;
	readonly maskContentByOwner: ReadonlyMap<string, MutableMaskContent>;
	readonly defContentById: ReadonlyMap<string, StaticDrawNode[]>;
	readonly repeatSourcesById: ReadonlyMap<string, StaticDrawNode[]>;
	/** Ids of the clip groups and clip paths that `clipStrokesByNode` was built from. */
	readonly clipStrokeSourceIds: ReadonlySet<string>;
	/** Objects inside a `path-union` group. The group can draw the shape and the
	 *  paint of those that have no node. */
	readonly unionSourceIds: ReadonlySet<string>;
	/** Nodes drawn from other objects, by the id of each object that shapes them,
	 *  however deeply it is nested. A clip path shapes its group. */
	readonly dependentNodesBySource: ReadonlyMap<string, readonly number[]>;
	/** Ids of the blends and of their key objects. */
	readonly blendPartIds: ReadonlySet<string>;
	/** Bounds that the node bounds of each text were computed from. */
	readonly appliedTextBounds: Map<string, BoundingBox>;
}

/** What a transient plan was built from. The structure is updated in place, so
 *  the parts of the document tell whether an object it refers to changed. */
interface TransientPlanRecord {
	readonly plan: TransientPlan;
	readonly structure: DocumentPlanStructure;
	readonly transientElements: TransientElements;
	readonly objects: Document["objects"];
	readonly layerNodes: Document["layerNodes"];
	readonly defs: Document["defs"];
	readonly filterLookup: FilterCapabilityLookup | null;
}

/** The nodes of a plan and what they draw, before anything is masked. */
type PlannedPicture = Pick<ScenePlan, "structure" | "transient">;

type TransientElements = ReadonlyMap<string, TransientElementEntry>;

interface MaskedNode {
	readonly nodeIndex: number;
	/** How many object masks the node sits inside. */
	readonly maskDepth: number;
	/** Def that the node is part of. */
	readonly defId: string | null;
}

interface MaskContent {
	readonly ownerNodeIndex: number;
	readonly nodes: readonly StaticDrawNode[];
}

interface MutableMaskContent extends MaskContent {
	readonly nodes: StaticDrawNode[];
}

const EMPTY_DEPENDENCIES: readonly string[] = [];
const NO_IDS: readonly string[] = [];
const NO_MASKS: readonly NodeMask[] = [];
const EMPTY_MASKS: ReadonlyMap<number, readonly NodeMask[]> = new Map();
const NO_INLINE_MASKS: ReadonlyMap<number, string> = new Map();
/** Links of a task before it is in a queue. */
const UNLINKED_TASK: BakeTaskLinks = {
	lastConsumer: "main",
	firstTask: 0,
	surfaceKeysByNode: new Map(),
};

const ARTBOARD_CANVAS_CLEAR: RawRGBA = { r: 0.9, g: 0.9, b: 0.9, a: 1.0 };
const INFINITE_CANVAS_CLEAR: RawRGBA = { r: 1.0, g: 1.0, b: 1.0, a: 1.0 };

const NO_FILTERS: FilterCapabilityLookup = { getHandler: () => undefined };
const NO_DEFS: UsedDefIds = { patternIds: new Set(), brushIds: new Set() };
const NO_CHANGES: ChangedElements = { upserted: new Set(), deleted: new Set() };
const cachedStructures = new WeakMap<DocumentCaches, MutableStructureRecord>();
const cachedTransientPlans = new WeakMap<DocumentCaches, TransientPlanRecord>();
const emptyTransientPlans = new WeakMap<DocumentPlanStructure, TransientPlan>();

/**
 * Resolve the document-scoped static draw hierarchy associated with `docCaches`,
 * or update it. The time of an update grows with the changed elements and the
 * content of the object masks.
 */
export function resolveDocumentPlanStructure(
	document: Document,
	docCaches: DocumentCaches,
	options: ResolveStructureOptions = {},
): DocumentPlanStructure {
	docCaches.bindAppearancePresets(
		document.appearancePresets,
		options.reuseStructure === false,
	);
	const cached =
		options.reuseStructure === false
			? undefined
			: cachedStructures.get(docCaches);
	const existing =
		cached?.presetsRevision === docCaches.appearancePresetsRevision
			? cached
			: undefined;

	const localBoundsCache = options.localBoundsCache ?? new Map();
	// Another canvas may have updated the structure already, but not the bounds
	// that this one holds.
	if (
		existing &&
		(existing.objectsRef !== document.objects || options.changedElements)
	) {
		dropStaleLocalBounds(localBoundsCache, existing, options.changedElements);
	}
	const measuredTextIds = applyMeasuredTextBounds(
		localBoundsCache,
		document,
		docCaches,
		existing,
	);

	if (existing) {
		if (
			measuredTextIds.size === 0 &&
			existing.objectsRef === document.objects &&
			existing.layerTreeRef === document.layerTree &&
			existing.layerNodesRef === document.layerNodes &&
			existing.artboardsLen === document.artboards.length
		) {
			return existing;
		}

		const changedElements = mergeMeasuredTexts(
			existing.objectsRef === document.objects
				? NO_CHANGES
				: options.changedElements,
			measuredTextIds,
		);
		if (
			changedElements &&
			canApplyDeltaUpdate(
				existing,
				document,
				docCaches,
				changedElements,
				options.filterLookup ?? null,
			)
		) {
			applyDeltaUpdate(
				existing,
				document,
				docCaches,
				changedElements,
				options.filterLookup ?? null,
				localBoundsCache,
			);
			return existing;
		}
	}

	const built = buildStructureRecord(
		document,
		docCaches,
		options.filterLookup ?? null,
		localBoundsCache,
		existing?.objectsRef === document.objects
			? existing.elementsMap
			: undefined,
	);
	// The canvases update the stored structure by what changed since they drew.
	// A render that does not reuse it may show the document of another time.
	if (options.reuseStructure !== false) cachedStructures.set(docCaches, built);
	return built;
}

/**
 * Plan the transient elements in `O(|transientElements|)`, over the structure
 * that `resolveDocumentPlanStructure` returned for the same `document`.
 */
export function resolveTransientPlan(
	document: Document,
	structure: DocumentPlanStructure,
	docCaches: DocumentCaches,
	transientElements: TransientElements | undefined,
	options: Pick<
		ResolveStructureOptions,
		"filterLookup" | "localBoundsCache"
	> = {},
): TransientPlan {
	if (!transientElements?.size) return getEmptyTransientPlan(structure);
	const { filterLookup = null } = options;
	const known = cachedTransientPlans.get(docCaches);
	if (
		known?.structure === structure &&
		known.transientElements === transientElements &&
		known.objects === document.objects &&
		known.layerNodes === document.layerNodes &&
		known.defs === document.defs &&
		known.filterLookup === filterLookup
	) {
		return known.plan;
	}
	const plan = buildTransientPlan(
		document,
		structure,
		docCaches,
		transientElements,
		filterLookup,
		options.localBoundsCache ?? new Map(),
	);
	cachedTransientPlans.set(docCaches, {
		plan,
		structure,
		transientElements,
		objects: document.objects,
		layerNodes: document.layerNodes,
		defs: document.defs,
		filterLookup,
	});
	return plan;
}

/**
 * Plan one render of the resolved nodes: which of them the view shows, how each
 * is drawn, and the masks they need. It allocates only for nodes that take more
 * than a draw into the open pass.
 */
export function planScene(
	structure: DocumentPlanStructure,
	transient: TransientPlan,
	viewport: Viewport,
	options: PlanSceneOptions = {},
): ScenePlan {
	const nodeCount = transient.baseNodeIndex + transient.nodesByIndex.length;
	const cullBounds = resolveCullBounds(viewport, options);
	const drawModeByNode = acquireZeroedDrawModeBuffer(
		options.drawModeBuffer,
		nodeCount,
	);
	const tables = [structure, transient];
	for (const table of tables) {
		if (table.nodesByIndex.length === 0) continue;
		const tableModes = drawModeByNode.subarray(
			table.baseNodeIndex,
			table.baseNodeIndex + table.nodesByIndex.length,
		);
		populateDrawModes(tableModes, table, cullBounds);
		if (options.elementFilter) {
			applyElementFilterMask(
				tableModes,
				table,
				transient.elementsMap,
				options.elementFilter,
			);
		}
	}

	const picture = { structure, transient };
	const masks = tables.some(({ maskedNodes }) => maskedNodes.length > 0)
		? planMasks(
				picture,
				drawModeByNode,
				options.filterLookup ?? null,
				options.editedGroupId,
			)
		: null;

	const nodes = {
		...picture,
		viewport,
		cullBounds,
		drawModeByNode,
		inlineMaskKeysByNode: masks?.inlineMaskKeysByNode ?? NO_INLINE_MASKS,
	};
	const masksByNode = masks?.masksByNode ?? EMPTY_MASKS;
	const redrawnScope = findRedrawnScope(nodes, options.redrawnScopeId);
	const scope = {
		...nodes,
		redrawnPreFiltersByNode: collectPreFiltersWithin(
			nodes,
			redrawnScope?.range ? redrawnScope.nodes : [],
			options.filterLookup ?? null,
		),
	};
	const bakedNodes = listBakedNodes(drawModeByNode);
	const drawn = {
		...scope,
		nodeDrawPlans: planNodeDraws(
			scope,
			masksByNode,
			bakedNodes,
			redrawnScope,
			options,
		),
	};
	return {
		...drawn,
		isolatedRedraw: planIsolatedRedraw(
			drawn,
			masksByNode,
			redrawnScope,
			options,
		),
		...planBakeQueue(
			drawn,
			masks?.maskBakes ?? [],
			bakedNodes,
			redrawnScope,
			options,
		),
	};
}

/** Text that each axis path is drawn beneath, by the id of the path. It is the
 *  lowest one that shows. One outside the region of a render counts too, or
 *  the path would change its place with the region. */
export function findTextAxisPainters(
	plan: Pick<
		ScenePlan,
		"structure" | "transient" | "drawModeByNode" | "cullBounds"
	>,
): ReadonlyMap<string, string> {
	const { structure, transient, drawModeByNode } = plan;
	const painters = new Map<string, string>();
	for (const nodeIndex of [
		...structure.axisTextNodes,
		...transient.axisTextNodes,
	]) {
		if (
			drawModeByNode[nodeIndex] === DrawNodeMode.Hidden &&
			!isOutsideRegion(plan, nodeIndex, plan.cullBounds)
		) {
			continue;
		}
		const text = getNodeElement(plan, getNode(plan, nodeIndex));
		if (text?.type !== "text" || !text.axisBinding) continue;
		const { pathObjectId } = text.axisBinding;
		if (!painters.has(pathObjectId)) painters.set(pathObjectId, text.id);
	}
	return painters;
}

/** The defs that something in the document or a preview is painted with. */
export function getUsedDefIds({
	structure,
	transient,
}: Pick<ScenePlan, "structure" | "transient">): UsedDefIds {
	return joinUsedDefIds(structure.usedDefIds, transient.usedDefIds);
}

/** Masks of the node, in the order they apply. */
export function getNodeMasks(
	plan: Pick<
		ScenePlan,
		"structure" | "transient" | "nodeDrawPlans" | "inlineMaskKeysByNode"
	>,
	nodeIndex: number,
): readonly NodeMask[] {
	const maskKey = plan.inlineMaskKeysByNode.get(nodeIndex);
	if (maskKey === undefined) {
		return plan.nodeDrawPlans.get(nodeIndex)?.masks ?? NO_MASKS;
	}
	const element = getNodeElement(plan, getNode(plan, nodeIndex));
	return [
		{
			maskKey,
			inverted:
				element?.mask?.inverted === true &&
				maskKey === buildObjectMaskKey(element.id),
		},
	];
}

/** Stands in `surfaceKeysByNode` for what the filters of a node draw beneath it.
 *  It is no index of a node. */
export function getUnderlayIndex(nodeIndex: number): number {
	return ~nodeIndex;
}

export function selectNodeTable(
	{ structure, transient }: Pick<ScenePlan, "structure" | "transient">,
	nodeIndex: number,
): DrawNodeTable {
	return nodeIndex < transient.baseNodeIndex ? structure : transient;
}

export function getTransformSlot(plan: ScenePlan, nodeIndex: number): number {
	const { transformSlotByNode, baseNodeIndex } = selectNodeTable(
		plan,
		nodeIndex,
	);
	return transformSlotByNode[nodeIndex - baseNodeIndex];
}

export function getParentMatrix(
	plan: Pick<ScenePlan, "structure" | "transient">,
	nodeIndex: number,
): ElementTransform | null {
	const { parentMatrixByNode, baseNodeIndex } = selectNodeTable(
		plan,
		nodeIndex,
	);
	return parentMatrixByNode[nodeIndex - baseNodeIndex] ?? null;
}

export function getNode(
	plan: Pick<ScenePlan, "structure" | "transient">,
	nodeIndex: number,
): StaticDrawNode {
	const { nodesByIndex, baseNodeIndex } = selectNodeTable(plan, nodeIndex);
	return nodesByIndex[nodeIndex - baseNodeIndex];
}

/** Node that draws the element `id`, wherever it is drawn. */
export function findNodeById(
	{ structure, transient }: Pick<ScenePlan, "structure" | "transient">,
	id: string,
): StaticDrawNode | undefined {
	for (const { nodeIndexById, nodesByIndex, baseNodeIndex } of [
		structure,
		transient,
	]) {
		const nodeIndex = nodeIndexById.get(id);
		if (nodeIndex !== undefined) return nodesByIndex[nodeIndex - baseNodeIndex];
	}
	return undefined;
}

/** Whether a layer shows the node. The others are drawn into textures. */
export function isLayerContent(
	plan: Pick<ScenePlan, "structure" | "transient">,
	nodeIndex: number,
): boolean {
	return nodeIndex < selectNodeTable(plan, nodeIndex).maskContentStartIndex;
}

/** Whether a render may draw what is inside the node where the view does not show
 *  it: into the bake of a filter, a def, a repeat or a mask. */
export function isDrawnPastView(
	plan: Pick<ScenePlan, "structure" | "transient">,
	nodeIndex: number,
): boolean {
	const table = selectNodeTable(plan, nodeIndex);
	return (
		!isLayerContent(plan, nodeIndex) ||
		readsWholeSubtree(
			table.unculledDrawModeByNode[nodeIndex - table.baseNodeIndex],
		) ||
		isInsideBake(table, nodeIndex)
	);
}

/**
 * The stroke of the clip path of a clip group, which is the node after the group.
 * It shares the transform slot of the clip path, which tells it from the stroke of
 * an outer clip group.
 */
export function findClipStrokeNode(
	plan: Pick<ScenePlan, "structure" | "transient">,
	{ nodeIndex, groupId }: Extract<StaticDrawNode, { kind: "container" }>,
): StaticDrawNode | undefined {
	const group = plan.transient.elementsMap.get(groupId);
	if (!group || !isGroup(group) || group.clipPathId == null) return undefined;
	const { subtreeEndByNode, nodesByIndex, baseNodeIndex, clipStrokesByNode } =
		selectNodeTable(plan, nodeIndex);
	const strokeIndex = subtreeEndByNode[nodeIndex - baseNodeIndex] + 1;
	const stroke = clipStrokesByNode.get(strokeIndex);
	return stroke?.id === getClipPathStrokeId(group.clipPathId)
		? nodesByIndex[strokeIndex - baseNodeIndex]
		: undefined;
}

/** World bounds of what the node paints, null when they are not known. */
export function getNodeBounds(
	plan: Pick<ScenePlan, "structure" | "transient">,
	nodeIndex: number,
): BoundingBox | null {
	const table = selectNodeTable(plan, nodeIndex);
	return readBoundsSlot(
		table.expandedWorldBoundsByNode,
		nodeIndex - table.baseNodeIndex,
	);
}

/** Bounds at `row` of a `expandedWorldBoundsByNode` array, null when it holds none. */
export function readBoundsSlot(
	expandedWorldBoundsByNode: Float32Array,
	row: number,
): BoundingBox | null {
	const offset = row * 4;
	const minX = expandedWorldBoundsByNode[offset];
	if (Number.isNaN(minX)) return null;
	const minY = expandedWorldBoundsByNode[offset + 1];
	const maxX = expandedWorldBoundsByNode[offset + 2];
	const maxY = expandedWorldBoundsByNode[offset + 3];
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Whether the node paints nothing in `region`. Null stands for everywhere. */
export function isOutsideRegion(
	plan: Pick<ScenePlan, "structure" | "transient">,
	nodeIndex: number,
	region: BoundingBox | null | undefined,
): boolean {
	if (!region) return false;
	const { expandedWorldBoundsByNode, baseNodeIndex } = selectNodeTable(
		plan,
		nodeIndex,
	);
	const offset = (nodeIndex - baseNodeIndex) * 4;
	return (
		expandedWorldBoundsByNode[offset] > region.maxX ||
		expandedWorldBoundsByNode[offset + 1] > region.maxY ||
		expandedWorldBoundsByNode[offset + 2] < region.minX ||
		expandedWorldBoundsByNode[offset + 3] < region.minY
	);
}

/** The shown layers with all that is drawn into each, bottom first. */
export function listLayersWithNodes({
	structure,
	transient,
}: Pick<ScenePlan, "structure" | "transient">): {
	layer: PlannedLayerSlice;
	nodes: readonly StaticDrawNode[];
}[] {
	return structure.layers.map((layer) => {
		const documentNodes = structure.rootNodes.slice(
			layer.rootStartIndex,
			layer.rootEndIndex,
		);
		const transientNodes = transient.byLayer.get(layer.layerId);
		if (!transientNodes) return { layer, nodes: documentNodes };
		return {
			layer: {
				...layer,
				requiresLayerIsolation:
					layer.requiresLayerIsolation ||
					transient.isolatedLayerIds.has(layer.layerId),
			},
			nodes: [...documentNodes, ...transientNodes],
		};
	});
}

/** Geometry filters that the groups above a node hand down to it. */
export function getInheritedPreFilters(
	plan: Pick<ScenePlan, "structure" | "transient" | "redrawnPreFiltersByNode">,
	nodeIndex: number,
): Filter[] | undefined {
	const { redrawnPreFiltersByNode } = plan;
	if (redrawnPreFiltersByNode.has(nodeIndex)) {
		return redrawnPreFiltersByNode.get(nodeIndex);
	}
	const { inheritedPreFiltersByNode, baseNodeIndex } = selectNodeTable(
		plan,
		nodeIndex,
	);
	return inheritedPreFiltersByNode[nodeIndex - baseNodeIndex];
}

/** Object that `node` draws. The stroke of a clip path is not one of the
 *  document. */
export function getNodeElement(
	plan: Pick<ScenePlan, "structure" | "transient">,
	node: StaticDrawNode,
): AnyArtObject | undefined {
	return getStoredElement(selectNodeTable(plan, node.nodeIndex), node);
}

function getStoredElement(
	{
		elementsMap,
		clipStrokesByNode,
	}: Pick<DrawNodeTable, "elementsMap" | "clipStrokesByNode">,
	node: StaticDrawNode,
): AnyArtObject | undefined {
	if (node.kind === "container") return elementsMap.get(node.groupId);
	return (
		elementsMap.get(node.elementId) ?? clipStrokesByNode.get(node.nodeIndex)
	);
}

/** Whether the node or something inside it is drawn from the picture beneath it.
 *  A blend mode, which reads it as well, does not count. */
export function containsBackdropRead(
	plan: Pick<ScenePlan, "structure" | "transient" | "drawModeByNode">,
	nodeIndex: number,
): boolean {
	const { subtreeEndByNode, baseNodeIndex } = selectNodeTable(plan, nodeIndex);
	const found = plan.drawModeByNode.indexOf(
		DrawNodeMode.BackdropBreak,
		nodeIndex,
	);
	return found !== -1 && found <= subtreeEndByNode[nodeIndex - baseNodeIndex];
}

/** Whether drawing `nodes` reads what lies beneath the surface they are in. */
export function hasBlendingNode(
	nodes: readonly StaticDrawNode[],
	plan: Pick<ScenePlan, "structure" | "transient">,
): boolean {
	return nodes.some(({ nodeIndex }) => {
		const { containsBlendByNode, baseNodeIndex } = selectNodeTable(
			plan,
			nodeIndex,
		);
		return containsBlendByNode[nodeIndex - baseNodeIndex] === 1;
	});
}

/** Whether `element` itself blends, whatever its children do. */
function blendsWithBackdrop(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): boolean {
	return (
		(element.blendMode ?? "normal") !== "normal" ||
		(element.compositionMode ?? "normal") !== "normal" ||
		hasBlendingAppearance(element) ||
		borrowsBlendingPaint(element, elementsMap)
	);
}

function hasBlendingAppearance(element: AnyArtObject): boolean {
	return localAppearances(element.filters).some(
		(filter) =>
			isFilterEnabled(filter) && (filter.blendMode ?? "normal") !== "normal",
	);
}

/** Whether a group paints anything: its own outline, or something inside it. */
export function hasGroupPicture(
	plan: Pick<ScenePlan, "drawModeByNode" | "transient">,
	{ groupId, children }: Extract<StaticDrawNode, { kind: "container" }>,
): boolean {
	const group = plan.transient.elementsMap.get(groupId);
	return (
		(group !== undefined && isGroup(group) && paintsGroupShape(group)) ||
		hasVisiblePicture(plan, children)
	);
}

/** Whether one of `nodes` paints anything. */
export function hasVisiblePicture(
	plan: Pick<ScenePlan, "drawModeByNode" | "transient">,
	nodes: readonly StaticDrawNode[],
): boolean {
	return nodes.some(
		(node) =>
			plan.drawModeByNode[node.nodeIndex] !== DrawNodeMode.Hidden &&
			(node.kind === "element" || hasGroupPicture(plan, node)),
	);
}

// ---------------------------------------------------------------------------
// Bake planning
// ---------------------------------------------------------------------------

/** The nodes of a plan with their modes and masks, before their draws are
 *  planned. */
type ScopedNodes = Omit<
	ScenePlan,
	"nodeDrawPlans" | "isolatedRedraw" | "bakeQueue" | "surfaceKeysByNode"
>;

type MasksByNode = ReadonlyMap<number, readonly NodeMask[]>;

/** What is drawn over the dimmed picture while it is edited from inside. */
interface RedrawnScope {
	readonly nodes: readonly StaticDrawNode[];
	/** First and last index of the nodes that the dimmed picture leaves out. Null
	 *  when the scope is a layer. */
	readonly range: readonly [number, number] | null;
	readonly layerId: string | null;
}

/** What a dimmed picture leaves out: the edited scope, which is drawn over it,
 *  or the element that an editor view stands in for. Undefined when an element
 *  is isolated without such a view or nothing is edited. */
export function getRedrawnScopeId(
	editing: Pick<FrameRequest, "editingScopeStack" | "isolatedEdit"> | undefined,
): string | undefined {
	const { isolatedEdit, editingScopeStack } = editing ?? {};
	if (isolatedEdit) {
		return isolatedEdit.editorView ? isolatedEdit.elementId : undefined;
	}
	return editingScopeStack?.at(-1)?.id;
}

/** Index in `bakeQueue` of the first task for what is drawn over the dimmed
 *  picture while `scopeId` is edited. The tasks after it are for that too. */
export function findFirstRedrawTask(
	plan: Pick<ScenePlan, "structure" | "transient" | "bakeQueue">,
	scopeId: string | undefined,
): number {
	const { bakeQueue } = plan;
	const scope = findRedrawnScope(plan, scopeId);
	if (!scope) return bakeQueue.length;
	// The nodes of a scope mostly follow each other, so few ranges are left.
	const ranges: [number, number][] = [];
	for (const node of scope.nodes) {
		const [first, last] = getNodeRange(plan, node);
		const previous = ranges.at(-1);
		if (previous?.[1] === first - 1) previous[1] = last;
		else ranges.push([first, last]);
	}
	const redrawn = bakeQueue.find(
		(task) =>
			task.lastConsumer === "main" &&
			"nodeIndex" in task &&
			ranges.some(
				([first, last]) => first <= task.nodeIndex && task.nodeIndex <= last,
			),
	);
	return redrawn?.firstTask ?? bakeQueue.length;
}

function findRedrawnScope(
	picture: PlannedPicture,
	scopeId: string | undefined,
): RedrawnScope | null {
	if (scopeId === undefined) return null;
	const { structure, transient } = picture;
	if (structure.layers.some(({ layerId }) => layerId === scopeId)) {
		const nodes =
			listLayersWithNodes(picture).find(
				({ layer }) => layer.layerId === scopeId,
			)?.nodes ?? [];
		return { nodes, range: null, layerId: scopeId };
	}
	const node = findNodeById({ structure, transient }, scopeId);
	if (!node || !isLayerContent(picture, node.nodeIndex)) return null;
	return {
		nodes: node.kind === "container" ? node.children : [node],
		range: getNodeRange(picture, node),
		layerId: null,
	};
}

/** The filters that `roots` and what is inside them are drawn with when those of
 *  the groups around `roots` are left out. Empty when there are none. */
function collectPreFiltersWithin(
	picture: PlannedPicture,
	roots: readonly StaticDrawNode[],
	filterLookup: FilterCapabilityLookup | null,
): ReadonlyMap<number, Filter[] | undefined> {
	const collected = new Map<number, Filter[] | undefined>();
	if (!filterLookup) return collected;
	const inheritsFilters = roots.some(({ nodeIndex }) => {
		const table = selectNodeTable(picture, nodeIndex);
		return table.inheritedPreFiltersByNode[nodeIndex - table.baseNodeIndex];
	});
	if (!inheritsFilters) return collected;
	const visit = (
		nodes: readonly StaticDrawNode[],
		inherited: Filter[] | undefined,
	): void => {
		for (const node of nodes) {
			collected.set(node.nodeIndex, inherited);
			const group = getNodeElement(picture, node);
			if (node.kind !== "container" || !group || !isGroup(group)) continue;
			visit(
				node.children,
				groupPassThroughPreFilters(group, inherited, filterLookup),
			);
		}
	};
	visit(roots, undefined);
	return collected;
}

/** Indices of the visible nodes that are not drawn inline, ascending. */
function listBakedNodes(drawModeByNode: Uint8Array): readonly number[] {
	const nodes: number[] = [];
	for (let index = 0; index < drawModeByNode.length; index++) {
		if (drawModeByNode[index] > DrawNodeMode.Inline) nodes.push(index);
	}
	return nodes;
}

function planNodeDraws(
	nodes: ScopedNodes,
	masksByNode: MasksByNode,
	bakedNodes: readonly number[],
	redrawnScope: RedrawnScope | null,
	options: PlanSceneOptions,
): ReadonlyMap<number, NodeDrawPlan> {
	const plans = new Map<number, NodeDrawPlan>();
	const addPlan = (node: StaticDrawNode, isKnockedOut: boolean): void => {
		if (nodes.drawModeByNode[node.nodeIndex] === DrawNodeMode.Hidden) return;
		const plan = planNodeDraw(nodes, masksByNode, node, isKnockedOut, options);
		if (plan) plans.set(node.nodeIndex, plan);
	};
	for (const nodeIndex of bakedNodes) {
		const node = getNode(nodes, nodeIndex);
		if (!plans.has(nodeIndex)) addPlan(node, false);
		// The children of an edited group are drawn on their own.
		if (
			node.kind === "container" &&
			node.knockout &&
			redrawnScope?.nodes !== node.children
		) {
			for (const child of node.children) {
				addPlan(child, !redrawnScope?.nodes.includes(child));
			}
		}
	}
	return plans;
}

/** Decide how nodes are drawn without the groups around them, whose knockout and
 *  geometry filters do not reach them then. */
function planIsolatedRedraw(
	drawn: ScopedNodes & Pick<ScenePlan, "nodeDrawPlans">,
	masksByNode: MasksByNode,
	redrawnScope: RedrawnScope | null,
	options: PlanSceneOptions,
): ScenePlan["isolatedRedraw"] {
	const roots = listIsolatedRoots(drawn, redrawnScope, options);
	const preFilters = collectPreFiltersWithin(
		drawn,
		roots,
		options.filterLookup ?? null,
	);
	const isAnyKnockedOut = roots.some(
		({ nodeIndex }) => drawn.nodeDrawPlans.get(nodeIndex)?.isKnockedOut,
	);
	if (!isAnyKnockedOut && preFilters.size === 0) return null;

	const redrawnPreFiltersByNode =
		preFilters.size > 0 ? preFilters : drawn.redrawnPreFiltersByNode;
	const nodes = { ...drawn, redrawnPreFiltersByNode };
	const nodeDrawPlans = new Map(drawn.nodeDrawPlans);
	for (const root of roots) {
		const [first, last] = getNodeRange(drawn, root);
		for (let index = first; index <= last; index++) {
			const known = nodeDrawPlans.get(index);
			if (!known) continue;
			const isRoot = index === first;
			const plan =
				isRoot && drawn.drawModeByNode[index] === DrawNodeMode.Inline
					? null
					: planNodeDraw(
							nodes,
							masksByNode,
							getNode(drawn, index),
							!isRoot && known.isKnockedOut,
							options,
						);
			if (plan) nodeDrawPlans.set(index, plan);
			else nodeDrawPlans.delete(index);
		}
	}
	return { nodeDrawPlans, redrawnPreFiltersByNode };
}

/** The nodes that `ScenePlan.isolatedRedraw` is about. The children of an edited
 *  group in a layer are not among them: nothing else shows them, so
 *  `nodeDrawPlans` draws them without the group already. */
function listIsolatedRoots(
	picture: PlannedPicture,
	redrawnScope: RedrawnScope | null,
	{ isolatedElementId, redrawnScopeId }: PlanSceneOptions,
): readonly StaticDrawNode[] {
	if (isolatedElementId) {
		const node = findNodeById(picture, isolatedElementId);
		return node ? [node] : [];
	}
	const scope =
		redrawnScopeId === undefined
			? undefined
			: findNodeById(picture, redrawnScopeId);
	if (scope?.kind !== "container") return [];
	const clipStroke = findClipStrokeNode(picture, scope);
	return [
		...(redrawnScope ? [] : scope.children),
		...(clipStroke ? [clipStroke] : []),
	];
}

/** Turn the mode, the masks and the filters of a node into how it is drawn. No
 *  other place does that. */
function planNodeDraw(
	nodes: ScopedNodes,
	masksByNode: MasksByNode,
	node: StaticDrawNode,
	isKnockedOut: boolean,
	options: PlanSceneOptions,
): NodeDrawPlan | null {
	const { drawModeByNode, transient } = nodes;
	const { nodeIndex } = node;
	const stored = getNodeElement(nodes, node);
	if (!stored) return null;
	const element = withInheritedPreFilters(
		stored,
		getInheritedPreFilters(nodes, nodeIndex),
	);
	const mode = drawModeByNode[nodeIndex];
	const filterPlan =
		mode === DrawNodeMode.PrebakedSurface || mode === DrawNodeMode.BackdropBreak
			? planFilterDraw(nodes, node, element, isKnockedOut, options)
			: null;
	const blendMode = element.blendMode ?? "normal";
	const ownCompositionMode = getOwnCompositionMode(element);
	const compositionMode =
		ownCompositionMode === "normal" && isKnockedOut
			? "knockout"
			: ownCompositionMode;
	const blends = blendMode !== "normal" || compositionMode !== "normal";
	const containsRead = containsBackdropRead(nodes, nodeIndex);

	const bakesFilters = filterPlan !== null && !filterPlan.isUnderlay;
	const makesSolids =
		filterPlan?.runs.some(({ kind }) => kind === "solids") === true;
	const readsBackdrop =
		isKnockedOut ||
		containsRead ||
		(makesSolids
			? // A mask needs a surface around the solids, which stops the pass.
				masksByNode.has(nodeIndex)
			: bakesFilters
				? blends
				: hasBlendingNode([node], nodes));
	return {
		element,
		masks: masksByNode.get(nodeIndex) ?? NO_MASKS,
		isKnockedOut,
		filterPlan,
		needsSurface:
			isKnockedOut ||
			blends ||
			hasBlendingAppearance(element) ||
			masksByNode.has(nodeIndex) ||
			(node.kind === "container" && mode !== DrawNodeMode.Inline),
		blendMode,
		compositionMode,
		// Without `isolated`, the children blend against what lies beneath.
		seesBackdrop:
			node.kind === "container" &&
			isGroup(element) &&
			!element.isolated &&
			(hasBlendingAppearance(element) ||
				borrowsBlendingPaint(element, transient.elementsMap) ||
				hasBlendingNode(node.children, nodes)),
		readsBackdrop,
		underlayReadsBackdrop: isKnockedOut || containsRead,
	};
}

/** How the filters of a node are baked, or null when it needs no bake. */
function planFilterDraw(
	nodes: ScopedNodes,
	{ nodeIndex }: StaticDrawNode,
	element: AnyArtObject,
	isKnockedOut: boolean,
	{
		filterHandlers,
		filterLookup,
		localBoundsCache,
		previewedElementIds,
	}: PlanSceneOptions,
): ElementBakePlan | null {
	if (!filterHandlers || !filterLookup) return null;
	const { transient, drawModeByNode } = nodes;
	const filterPlan = planElementFilters(
		element,
		planBoundsOf(
			element,
			transient.elementsMap,
			filterLookup,
			previewedElementIds?.has(element.id) ? undefined : localBoundsCache,
			getParentMatrix(nodes, nodeIndex),
		),
		filterHandlers,
		isKnockedOut,
		// This is how such a node is drawn where no backdrop is known.
		drawModeByNode[nodeIndex] === DrawNodeMode.BackdropBreak,
	);
	return filterPlan?.kind === "bake" &&
		filterPlan.runs.some(({ kind }) => kind !== "draw")
		? filterPlan
		: null;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type MutableBakeTask = {
	[T in BakeTask as T["kind"]]: Mutable<T>;
}[BakeTask["kind"]];

/** What the pictures of some nodes are drawn into. */
interface BakeConsumer {
	readonly surfaceKeysByNode: Map<number, string>;
	/** Tasks whose results it reads. */
	readonly tasks: MutableBakeTask[];
	readonly firstTask: number;
}

/** The queue while it is written, and what it is written from. */
interface BakeQueueDraft {
	readonly plan: ScopedNodes & Pick<ScenePlan, "nodeDrawPlans">;
	readonly bakedNodes: readonly number[];
	readonly targetSize: PlanSceneOptions["targetSize"];
	readonly queue: MutableBakeTask[];
	readonly atlasItems: PlannedAtlasItem[];
	/** Nodes from the first to the last index, whose content is drawn later. */
	skippedRange: readonly [number, number] | null;
}

/**
 * List the pictures that the nodes of `plan` need, in draw order. Which of them
 * an earlier render left, how large the others are, and which are made just
 * before they are drawn is up to `planKeptPictures`.
 */
function planBakeQueue(
	plan: BakeQueueDraft["plan"],
	maskBakes: readonly PlannedMaskBake[],
	bakedNodes: readonly number[],
	redrawnScope: RedrawnScope | null,
	{ targetSize, filterLookup = null }: PlanSceneOptions,
): Pick<ScenePlan, "bakeQueue" | "surfaceKeysByNode"> {
	const draft: BakeQueueDraft = {
		plan,
		bakedNodes,
		targetSize,
		queue: [],
		atlasItems: [],
		skippedRange: redrawnScope?.range ?? null,
	};
	const scene = openConsumer(draft);
	addMasksAndDefs(draft, scene, maskBakes, filterLookup);
	for (const { layer, nodes } of bakedNodes.length > 0
		? listLayersWithNodes(plan)
		: []) {
		if (layer.layerId === redrawnScope?.layerId) continue;
		addNodes(draft, scene, nodes, !layer.requiresLayerIsolation);
	}
	if (draft.atlasItems.length > 0) {
		pushTask(draft, scene, openConsumer(draft), {
			kind: "bake-color-atlas",
			items: draft.atlasItems,
		});
	}

	draft.skippedRange = null;
	addNodes(draft, scene, redrawnScope?.nodes ?? []);
	return {
		bakeQueue: draft.queue,
		surfaceKeysByNode: scene.surfaceKeysByNode,
	};
}

/** A clip shape is plain white. The content of an object mask can be painted
 *  with a def, and the content of a def can hold object masks. */
function addMasksAndDefs(
	draft: BakeQueueDraft,
	scene: BakeConsumer,
	maskBakes: readonly PlannedMaskBake[],
	filterLookup: FilterCapabilityLookup | null,
): void {
	const { plan } = draft;
	const { structure, transient } = plan;
	const addMask = (mask: PlannedMaskBake): void => {
		const picture = openConsumer(draft);
		addNodes(draft, picture, mask.contentNodes);
		pushTask(draft, scene, picture, {
			kind: "bake-mask",
			maskKey: mask.maskKey,
			plan: mask,
		});
	};
	const silhouettes = maskBakes.filter(({ mode }) => mode === "silhouette");
	const appearances = maskBakes.filter(({ mode }) => mode === "appearance");
	for (const mask of silhouettes) addMask(mask);

	const getContent = (defId: string) =>
		structure.defContentById.get(defId) ??
		transient.defContentById.get(defId) ??
		[];
	for (const defId of sortDefsByDependency(
		getUsedDefIds(plan),
		(id) =>
			getContent(id).flatMap((node) => getNodeElement(plan, node)?.id ?? []),
		transient.elementsMap,
		filterLookup,
	)) {
		for (const mask of appearances) {
			if (mask.defId === defId) addMask(mask);
		}
		const def = openConsumer(draft);
		addNodes(draft, def, getContent(defId));
		pushTask(draft, scene, def, { kind: "bake-def", defId });
	}
	for (const mask of appearances) {
		if (mask.defId === null) addMask(mask);
	}
}

/** Add what the nodes are drawn from, and what lies inside inline ones. */
function addNodes(
	draft: BakeQueueDraft,
	consumer: BakeConsumer,
	nodes: readonly StaticDrawNode[],
	fitsAtlas = false,
): void {
	const { plan, bakedNodes } = draft;
	for (const root of nodes) {
		const [first, last] = getNodeRange(plan, root);
		let position = findFirstFrom(bakedNodes, first);
		while (position < bakedNodes.length && bakedNodes[position] <= last) {
			const nodeIndex = bakedNodes[position];
			const [skippedFirst, skippedLast] = draft.skippedRange ?? [-1, -1];
			if (nodeIndex >= skippedFirst && nodeIndex <= skippedLast) {
				position = findFirstFrom(bakedNodes, skippedLast + 1);
				continue;
			}
			const node = getNode(plan, nodeIndex);
			addNode(draft, consumer, node, fitsAtlas);
			position = findFirstFrom(bakedNodes, getNodeRange(plan, node)[1] + 1);
		}
	}
}

function addNode(
	draft: BakeQueueDraft,
	consumer: BakeConsumer,
	node: StaticDrawNode,
	fitsAtlas: boolean,
): void {
	const { plan } = draft;
	const { nodeIndex } = node;
	const mode = plan.drawModeByNode[nodeIndex];
	const drawPlan = plan.nodeDrawPlans.get(nodeIndex);
	if (!drawPlan || mode === DrawNodeMode.BackdropBreak) return;
	const { element, filterPlan, readsBackdrop, needsSurface } = drawPlan;
	if (filterPlan) {
		addFilterBake(draft, consumer, node, drawPlan, filterPlan);
		// The filters of an underlay draw only what lies beneath the element.
		if (!filterPlan.isUnderlay) return;
		if (!drawPlan.isKnockedOut && isGroup(element) && !element.isolated) {
			addContent(draft, consumer, node);
			return;
		}
	}

	const shared = {
		nodeIndex,
		element,
		bounds: getNodeBounds(plan, nodeIndex),
	};
	if (node.kind === "container") {
		if (!isGroup(element) || !hasGroupPicture(plan, node)) return;
		const task = {
			...shared,
			kind: "bake-isolated-group",
			nodes: node.children,
		} as const;
		if (
			fitsAtlas &&
			!readsBackdrop &&
			!node.knockout &&
			node.children.every((child) => drawsInline(plan, child)) &&
			addAtlasItem(draft, consumer, task)
		) {
			return;
		}
		const group = openConsumer(draft);
		addContent(draft, group, node);
		pushNodeTask(draft, consumer, group, task);
		return;
	}
	const task = {
		...shared,
		kind: "bake-isolated-element",
		nodes: [node],
	} as const;
	if (element.type === "repeat") {
		if (!needsSurface) {
			addRepeatSource(draft, consumer, node, element);
			return;
		}
		const surface = openConsumer(draft);
		addRepeatSource(draft, surface, node, element);
		pushNodeTask(draft, consumer, surface, task);
		return;
	}
	// Nothing is made ahead for an element whose pass stops anyway.
	if (readsBackdrop || !needsSurface) return;
	if (fitsAtlas && addAtlasItem(draft, consumer, task)) return;
	pushNodeTask(draft, consumer, openConsumer(draft), task);
}

function addFilterBake(
	draft: BakeQueueDraft,
	consumer: BakeConsumer,
	node: StaticDrawNode,
	{ element }: NodeDrawPlan,
	{ runs, textureBounds }: ElementBakePlan,
): void {
	const picture = openConsumer(draft);
	if (element.type === "repeat") {
		addRepeatSource(draft, picture, node, element);
	} else {
		addContent(draft, picture, node);
	}
	pushNodeTask(draft, consumer, picture, {
		kind: runs.some(({ kind }) => kind === "solids")
			? "bake-solid3d"
			: "bake-filter",
		nodeIndex: node.nodeIndex,
		element,
		bounds: textureBounds,
		nodes: node.kind === "container" ? node.children : [node],
	});
}

/** Add what the children of a group are drawn from. */
function addContent(
	draft: BakeQueueDraft,
	consumer: BakeConsumer,
	node: StaticDrawNode,
): void {
	if (node.kind !== "container") return;
	if (!node.knockout) {
		addNodes(draft, consumer, node.children);
		return;
	}
	for (const child of node.children) {
		// The shape of an element is knocked out as it is drawn.
		if (
			child.kind === "container" ||
			draft.plan.drawModeByNode[child.nodeIndex] ===
				DrawNodeMode.PrebakedSurface
		) {
			addNode(draft, consumer, child, false);
		}
	}
}

function addRepeatSource(
	draft: BakeQueueDraft,
	consumer: BakeConsumer,
	{ nodeIndex }: StaticDrawNode,
	repeat: RepeatObject,
): void {
	const nodes =
		selectNodeTable(draft.plan, nodeIndex).repeatSourcesById.get(repeat.id) ??
		[];
	if (!hasVisiblePicture(draft.plan, nodes)) return;
	const source = openConsumer(draft);
	addNodes(draft, source, nodes);
	pushNodeTask(draft, consumer, source, {
		kind: "bake-repeat-source",
		nodeIndex,
		element: repeat,
		bounds: null,
		nodes,
	});
}

/** Plan a small surface into a shared page. False when it is too large. The
 *  texels of a surface match those of a rotated target nowhere, and a filtered
 *  sample at the edge of a slot would read its neighbour. */
function addAtlasItem(
	{ plan, targetSize, atlasItems }: BakeQueueDraft,
	consumer: BakeConsumer,
	ownSurface: Omit<
		PlannedAtlasItem["ownSurface"],
		keyof BakeTaskLinks | "surfaceKey"
	>,
): boolean {
	const { nodeIndex, bounds } = ownSurface;
	const { viewport } = plan;
	if (!targetSize || viewport.rotation !== 0 || !bounds) return false;
	const area = computeSurfaceArea(
		{ texture: targetSize, viewport },
		bounds,
		Number.POSITIVE_INFINITY,
	);
	if (
		!area ||
		area.width > MAX_ATLAS_SLOT_SIZE ||
		area.height > MAX_ATLAS_SLOT_SIZE
	) {
		return false;
	}
	const surfaceKey = `bake-color-atlas:${nodeIndex}`;
	consumer.surfaceKeysByNode.set(nodeIndex, surfaceKey);
	atlasItems.push({
		nodeIndex,
		surfaceKey,
		worldBounds: area.bounds,
		ownSurface: { ...ownSurface, ...UNLINKED_TASK, surfaceKey },
	});
	return true;
}

function openConsumer({ queue }: BakeQueueDraft): BakeConsumer {
	return {
		surfaceKeysByNode: new Map(),
		tasks: [],
		firstTask: queue.length,
	};
}

function pushNodeTask(
	draft: BakeQueueDraft,
	consumer: BakeConsumer,
	picture: BakeConsumer,
	task: Omit<NodeBakeTask, keyof BakeTaskLinks | "surfaceKey"> & {
		readonly kind: Extract<BakeTask, { nodeIndex: number }>["kind"];
	},
): void {
	const surfaceKey = `${task.kind}:${task.nodeIndex}:${draft.queue.length}`;
	consumer.surfaceKeysByNode.set(getPictureIndex(draft.plan, task), surfaceKey);
	pushTask(draft, consumer, picture, {
		...task,
		surfaceKey,
	} as DistributedOmit<MutableBakeTask, keyof BakeTaskLinks>);
}

/** Add the task that makes `picture`, after everything inside it. */
function pushTask(
	{ queue }: BakeQueueDraft,
	consumer: BakeConsumer,
	{ surfaceKeysByNode, tasks, firstTask }: BakeConsumer,
	task: DistributedOmit<MutableBakeTask, keyof BakeTaskLinks>,
): void {
	for (const part of tasks) part.lastConsumer = queue.length;
	const added: MutableBakeTask = {
		...task,
		...UNLINKED_TASK,
		firstTask,
		surfaceKeysByNode,
	};
	queue.push(added);
	consumer.tasks.push(added);
}

/** Whether the task draws what the filters of a node put beneath it. */
export function drawsUnderlay(
	{ nodeDrawPlans }: Pick<ScenePlan, "nodeDrawPlans">,
	{ kind, nodeIndex }: Pick<NodeBakeTask, "nodeIndex"> & Pick<BakeTask, "kind">,
): boolean {
	return (
		kind === "bake-filter" &&
		nodeDrawPlans.get(nodeIndex)?.filterPlan?.isUnderlay === true
	);
}

/** Where the result of the task stands in `surfaceKeysByNode`. */
export function getPictureIndex(
	plan: Pick<ScenePlan, "nodeDrawPlans">,
	task: Pick<NodeBakeTask, "nodeIndex"> & Pick<BakeTask, "kind">,
): number {
	return drawsUnderlay(plan, task)
		? getUnderlayIndex(task.nodeIndex)
		: task.nodeIndex;
}

/** Position in the ascending `values` of the first one from `start` on. */
function findFirstFrom(values: readonly number[], start: number): number {
	let low = 0;
	let high = values.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (values[middle] < start) low = middle + 1;
		else high = middle;
	}
	return low;
}

/** Index of the node and of its last descendant. */
function getNodeRange(
	plan: Pick<ScenePlan, "structure" | "transient">,
	{ nodeIndex }: StaticDrawNode,
): readonly [number, number] {
	const { subtreeEndByNode, baseNodeIndex } = selectNodeTable(plan, nodeIndex);
	return [nodeIndex, subtreeEndByNode[nodeIndex - baseNodeIndex]];
}

/** Whether `node` and all of its descendants draw without a surface. */
function drawsInline(
	plan: Pick<ScenePlan, "drawModeByNode">,
	node: StaticDrawNode,
): boolean {
	const mode = plan.drawModeByNode[node.nodeIndex];
	if (mode === DrawNodeMode.Hidden) return true;
	return (
		mode === DrawNodeMode.Inline &&
		(node.kind === "element" ||
			(!node.knockout &&
				node.children.every((child) => drawsInline(plan, child))))
	);
}

type DistributedOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;

/**
 * Whether a group paints its combined shape with a paint of a child that
 * blends. Such a child has no node, and its paint ends the pass of the group.
 */
function borrowsBlendingPaint(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): boolean {
	if (!isGroup(element) || !hasGroupPathUnion(element)) return false;
	const blends = (item: AnyArtObject): boolean =>
		(item.blendMode ?? "normal") !== "normal" ||
		hasBlendingAppearance(item) ||
		(getContainerChildIds(item) ?? []).some((childId) => {
			const child = elementsMap.get(childId);
			return child !== undefined && blends(child);
		});
	return element.childIds.some((childId) => {
		const child = elementsMap.get(childId);
		return child !== undefined && blends(child);
	});
}

// ---------------------------------------------------------------------------
// Mask planning
// ---------------------------------------------------------------------------

/**
 * Decide which masks each visible node takes and whether its own shader
 * multiplies them in. The shader multiplies the mask into each draw on its
 * own, so where two draws overlap on the soft edge of the mask, the lower one
 * would show through. A clip group therefore draws straight onto its target
 * only when it holds a single draw; any other clip group is drawn to a surface
 * and masked once.
 */
function planMasks(
	picture: PlannedPicture,
	drawModeByNode: Uint8Array,
	filterLookup: FilterCapabilityLookup | null,
	editedGroupId: string | undefined,
): {
	maskBakes: PlannedMaskBake[];
	masksByNode: MasksByNode;
	inlineMaskKeysByNode: ReadonlyMap<number, string>;
} {
	const { structure, transient } = picture;
	const { elementsMap } = transient;
	const masksByNode = new Map<number, NodeMask[]>();
	/** Content of the masks that are needed outside the view as well. */
	const uncroppedContent = new Set<number>();
	const bakesByDepth = new Map<number, PlannedMaskBake[]>();

	const addMask = (
		nodeIndex: number,
		maskDepth: number,
		bake: PlannedMaskBake,
		inverted: boolean,
	): void => {
		const nodeMasks = masksByNode.get(nodeIndex);
		const mask: NodeMask = { maskKey: bake.maskKey, inverted };
		if (nodeMasks) nodeMasks.push(mask);
		else masksByNode.set(nodeIndex, [mask]);

		const depthBakes = bakesByDepth.get(maskDepth);
		if (depthBakes) depthBakes.push(bake);
		else bakesByDepth.set(maskDepth, [bake]);
	};

	for (const { nodeIndex, maskDepth, defId } of [
		...structure.maskedNodes,
		...transient.maskedNodes,
	]) {
		if (drawModeByNode[nodeIndex] === DrawNodeMode.Hidden) continue;
		const table = selectNodeTable(picture, nodeIndex);
		const node = table.nodesByIndex[nodeIndex - table.baseNodeIndex];
		const element = getNodeElement(picture, node);
		const coverBounds = getNodeBounds(picture, nodeIndex);
		if (!element || !coverBounds) continue;
		const ignoresView =
			nodeIndex >= table.detachedStartIndex ||
			isInsideBake(table, nodeIndex) ||
			uncroppedContent.has(nodeIndex);

		const clippedChild =
			node.kind === "container" ? findOnlyVisibleChild(table, node) : null;
		if (
			node.kind === "container" &&
			isGroup(element) &&
			element.id !== editedGroupId &&
			element.clipPathId != null &&
			elementsMap.has(element.clipPathId) &&
			clippedChild &&
			drawsClippedChildInline(
				element,
				node,
				getNodeElement(picture, clippedChild),
				filterLookup,
			)
		) {
			drawModeByNode[nodeIndex] = DrawNodeMode.Inline;
			addMask(
				clippedChild.nodeIndex,
				maskDepth,
				{
					maskKey: buildClipMaskKey(element.clipPathId),
					mode: "silhouette",
					sourceIds: [element.clipPathId],
					coverBounds,
					contentNodes: [],
					defId,
					ignoresView,
				},
				false,
			);
		}

		// An enabled mask without any existing object leaves its owner unmasked.
		const { mask } = element;
		const content = table.maskContentByOwner.get(element.id);
		if (!mask || mask.enabled === false || !content) continue;
		const sourceIds = mask.elementIds.filter((id) => elementsMap.has(id));
		if (sourceIds.length === 0) continue;
		// The masks of the content itself come later in the list.
		for (const root of ignoresView ? content.nodes : []) {
			const [first, last] = getNodeRange(picture, root);
			for (let index = first; index <= last; index++) {
				drawModeByNode[index] =
					table.unculledDrawModeByNode[index - table.baseNodeIndex];
				uncroppedContent.add(index);
			}
		}
		addMask(
			nodeIndex,
			maskDepth,
			{
				maskKey: buildObjectMaskKey(element.id),
				mode: "appearance",
				sourceIds,
				coverBounds,
				contentNodes: content.nodes,
				defId,
				ignoresView,
			},
			mask.inverted === true,
		);
	}

	const inlineMaskKeysByNode = new Map<number, string>();
	for (const [nodeIndex, nodeMasks] of masksByNode) {
		if (drawModeByNode[nodeIndex] !== DrawNodeMode.Inline) continue;
		const { nodesByIndex, parentNodeByNode, baseNodeIndex } = selectNodeTable(
			picture,
			nodeIndex,
		);
		const node = nodesByIndex[nodeIndex - baseNodeIndex];
		const parentIndex = parentNodeByNode[nodeIndex - baseNodeIndex];
		const parent =
			parentIndex >= 0 ? nodesByIndex[parentIndex - baseNodeIndex] : null;
		const isKnockedOut = parent?.kind === "container" && parent.knockout;
		if (
			node.kind === "element" &&
			nodeMasks.length === 1 &&
			!isKnockedOut &&
			samplesInlineMask(elementsMap.get(node.elementId))
		) {
			inlineMaskKeysByNode.set(nodeIndex, nodeMasks[0].maskKey);
		} else {
			drawModeByNode[nodeIndex] = DrawNodeMode.OnDemandSurface;
		}
	}

	// The content of a mask can itself be masked, so the deepest masks bake first.
	const maskBakes = new Map<string, PlannedMaskBake>();
	for (const bake of [...bakesByDepth]
		.sort(([a], [b]) => b - a)
		.flatMap(([, bakes]) => bakes)) {
		const { maskKey, coverBounds, ignoresView } = bake;
		const known = maskBakes.get(maskKey);
		maskBakes.set(
			maskKey,
			known
				? {
						...known,
						coverBounds:
							unionBounds([
								{ bounds: known.coverBounds },
								{ bounds: coverBounds },
							]) ?? coverBounds,
						ignoresView: known.ignoresView || ignoresView,
					}
				: bake,
		);
	}
	return {
		maskBakes: [...maskBakes.values()],
		masksByNode,
		inlineMaskKeysByNode,
	};
}

/** Whether every draw of the element samples the mask of its transform slot. A
 *  picture, or a mesh that can hold one, is drawn by blits that take none. */
function samplesInlineMask(element: AnyArtObject | undefined): boolean {
	return (
		element?.type === "path" ||
		element?.type === "compound-path" ||
		element?.type === "text" ||
		element?.type === "blend"
	);
}

/** Whether a filtered container draws the node, which it may do past the view. */
function isInsideBake(
	{ parentNodeByNode, unculledDrawModeByNode, baseNodeIndex }: DrawNodeTable,
	nodeIndex: number,
): boolean {
	let index = parentNodeByNode[nodeIndex - baseNodeIndex];
	while (index >= 0) {
		if (readsWholeSubtree(unculledDrawModeByNode[index - baseNodeIndex])) {
			return true;
		}
		index = parentNodeByNode[index - baseNodeIndex];
	}
	return false;
}

/** Whether a container with `mode` can draw its children where the view does
 *  not show them. */
function readsWholeSubtree(mode: number): boolean {
	return (
		mode === DrawNodeMode.PrebakedSurface || mode === DrawNodeMode.BackdropBreak
	);
}

/** The only child of the container that is visible, null when there are more or
 *  none. A child outside the view counts too. */
function findOnlyVisibleChild(
	table: DrawNodeTable,
	{ children }: Extract<StaticDrawNode, { kind: "container" }>,
): StaticDrawNode | null {
	const { unculledDrawModeByNode, baseNodeIndex } = table;
	let only: StaticDrawNode | null = null;
	for (const child of children) {
		const mode = unculledDrawModeByNode[child.nodeIndex - baseNodeIndex];
		if (mode === DrawNodeMode.Hidden) continue;
		if (only) return null;
		only = child;
	}
	return only;
}

/** Whether clipping is all a clip group does and `child`, the only one that is
 *  visible, is a single draw. */
function drawsClippedChildInline(
	group: Group,
	node: Extract<StaticDrawNode, { kind: "container" }>,
	child: AnyArtObject | undefined,
	filterLookup: FilterCapabilityLookup | null,
): boolean {
	if (
		node.isolatesBeyondClip ||
		hasGroupAppearances(group) ||
		hasGroupPathUnion(group)
	) {
		return false;
	}
	if (child?.type === "image" || child?.type === "custom") return true;
	return (
		child?.type === "path" &&
		filterLookup !== null &&
		collectDrawableAppearances(child, filterLookup).length <= 1
	);
}

// ---------------------------------------------------------------------------
// Structure build, reuse, and O(|changed|) delta update helpers
// ---------------------------------------------------------------------------

function canApplyDeltaUpdate(
	record: MutableStructureRecord,
	document: Document,
	docCaches: DocumentCaches,
	changedElements: ChangedElements | null | undefined,
	filterLookup: FilterCapabilityLookup | null,
): boolean {
	if (!changedElements || changedElements.deleted.size > 0) return false;
	if (
		record.artboardsLen !== document.artboards.length ||
		!showsSameLayerContent(record, document)
	) {
		return false;
	}
	if (changedElements.upserted.size === 0) return true;

	for (const id of changedElements.upserted) {
		const stored = document.objects[id];
		const prev = record.elementsMap.get(id);
		if (!stored || !prev) return false;
		const next = docCaches.expandAppearancePresets(stored);
		if (record.clipStrokeSourceIds.has(id)) return false;

		const nodeIndex = record.nodeIndexById.get(id);
		const inheritedPreFilters =
			nodeIndex === undefined
				? undefined
				: record.inheritedPreFiltersByNode[nodeIndex];
		if (
			!hasSameContent(
				readNodeRebuildValues(prev, inheritedPreFilters, filterLookup),
				readNodeRebuildValues(next, inheritedPreFilters, filterLookup),
			)
		) {
			return false;
		}
		if (next.filters !== prev.filters) {
			// A blend takes over some of the appearances of its keys.
			if (record.blendPartIds.has(id)) return false;
			if (filterLookup && !paintsWithSameDefs(prev, next, filterLookup)) {
				return false;
			}
		}

		if (
			isShown(next) !== isShown(prev) &&
			(nodeIndex === undefined ||
				// A `path-union` group makes nodes only for some visible children.
				record.unionSourceIds.has(id) ||
				// The layer may have to be isolated for a composition mode or not.
				hasCompositionModeWithin(record, nodeIndex))
		) {
			return false;
		}

		if (nodeIndex === undefined) {
			// Off-layer object update that still doesn't exist in the drawn tree.
			if (getContainerChildIds(next)) return false;
			// A clip path without a node gains one when it gets a stroke.
			if (next.filters !== prev.filters) return false;
			if (record.unionSourceIds.has(id)) return false;
		}
	}

	return true;
}

function isShown(element: AnyArtObject): boolean {
	return element.visible !== false;
}

/** Whether the node or a descendant of it has a composition mode. */
function hasCompositionModeWithin(
	record: MutableStructureRecord,
	nodeIndex: number,
): boolean {
	const end = record.subtreeEndByNode[nodeIndex];
	for (let index = nodeIndex; index <= end; index++) {
		const element = getStoredElement(record, record.nodesByIndex[index]);
		if (element && getOwnCompositionMode(element) !== "normal") return true;
	}
	return false;
}

/** Whether the document shows the layers that `record` was built from, with the
 *  same elements in each. */
function showsSameLayerContent(
	{ layerTreeRef, layerNodesRef }: MutableStructureRecord,
	document: Document,
): boolean {
	if (
		layerTreeRef === document.layerTree &&
		layerNodesRef === document.layerNodes
	) {
		return true;
	}
	const listContent = (list: Parameters<typeof collectShownLayers>[0]) =>
		collectShownLayers(list).map(({ id, elementIds }) => ({ id, elementIds }));
	return hasSameContent(
		listContent({ layerTree: layerTreeRef, layerNodes: layerNodesRef }),
		listContent(document),
	);
}

/**
 * The values of an element that `applyDeltaUpdate` cannot apply. A change to
 * one of them needs `buildStructureRecord`.
 */
interface NodeRebuildValues {
	readonly type: AnyArtObject["type"];
	readonly isGuide: boolean;
	readonly compositionMode: CompositionMode;
	readonly childIds: readonly string[];
	readonly clipPathId: string | null;
	readonly maskElementIds: readonly string[];
	/** The path that a text runs along. */
	readonly axisPathId: string | null;
	readonly hasPathUnion: boolean;
	/** Geometry filters that a group passes down to its children. */
	readonly passedPreFilters: Filter[] | undefined;
}

/**
 * `buildNodeTable` makes the nodes from these values, and `canApplyDeltaUpdate`
 * compares them, so that a value added here is taken into account by both.
 */
function readNodeRebuildValues(
	element: AnyArtObject,
	inheritedPreFilters: Filter[] | undefined,
	filterLookup: FilterCapabilityLookup | null,
): NodeRebuildValues {
	const group = isGroup(element) ? element : null;
	let passedPreFilters: Filter[] | undefined;
	if (group) {
		passedPreFilters = filterLookup
			? groupPassThroughPreFilters(group, inheritedPreFilters, filterLookup)
			: inheritedPreFilters;
	}
	return {
		type: element.type,
		isGuide: element.isGuide === true,
		compositionMode: getOwnCompositionMode(element),
		childIds: getContainerChildIds(element) ?? NO_IDS,
		clipPathId: group?.clipPathId ?? null,
		maskElementIds: element.mask?.elementIds ?? NO_IDS,
		axisPathId:
			(element.type === "text" && element.axisBinding?.pathObjectId) || null,
		hasPathUnion: group !== null && hasGroupPathUnion(group),
		passedPreFilters,
	};
}

function paintsWithSameDefs(
	a: AnyArtObject,
	b: AnyArtObject,
	filterLookup: FilterCapabilityLookup,
): boolean {
	const [defsOfA, defsOfB] = [a, b].map(({ filters }) => {
		const patternIds = new Set<string>();
		const brushIds = new Set<string>();
		addReferencedDefIds(filters, filterLookup, patternIds, brushIds);
		return { patternIds, brushIds };
	});
	return (
		hasSameIds(defsOfA.patternIds, defsOfB.patternIds) &&
		hasSameIds(defsOfA.brushIds, defsOfB.brushIds)
	);
}

function hasSameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	return a.size === b.size && a.isSubsetOf(b);
}

function applyDeltaUpdate(
	record: MutableStructureRecord,
	document: Document,
	docCaches: DocumentCaches,
	changedElements: ChangedElements,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache,
): void {
	// The store of a canvas tells by the array whether bounds may have changed.
	record.expandedWorldBoundsByNode = record.expandedWorldBoundsByNode.slice();
	const {
		elementsMap,
		nodeIndexById,
		nodesByIndex,
		parentNodeByNode,
		parentMatrixByNode,
		unculledDrawModeByNode,
	} = record;

	if (
		record.layerTreeRef !== document.layerTree ||
		record.layerNodesRef !== document.layerNodes
	) {
		const shownLayers = collectShownLayers(document);
		record.layers = record.layers.map((slice, index) => ({
			...slice,
			...describeLayerCompositing(shownLayers[index], slice.hasCompositionMode),
		}));
		record.layerTreeRef = document.layerTree;
		record.layerNodesRef = document.layerNodes;
	}

	for (const id of changedElements.upserted) {
		const next = document.objects[id];
		if (next) elementsMap.set(id, docCaches.expandAppearancePresets(next));
	}

	const staleNodeIndices = new Set<number>();
	for (const id of changedElements.upserted) {
		const nodeIndex = nodeIndexById.get(id);
		if (nodeIndex !== undefined) staleNodeIndices.add(nodeIndex);
		for (const dependent of record.dependentNodesBySource.get(id) ?? []) {
			staleNodeIndices.add(dependent);
		}
	}

	const staleContainers = new Set<number>();
	for (const nodeIndex of staleNodeIndices) {
		const rawElement = getStoredElement(record, nodesByIndex[nodeIndex]);
		if (!rawElement) continue;

		const parentMatrix = parentMatrixByNode[nodeIndex] ?? null;
		const metrics = classifyNodeMetrics(rawElement, filterLookup);

		const existingNode = nodesByIndex[nodeIndex];
		const isHidden =
			!isShown(rawElement) || record.insideHiddenByNode[nodeIndex] === 1;
		const changesVisibility =
			isHidden !== (unculledDrawModeByNode[nodeIndex] === DrawNodeMode.Hidden);
		unculledDrawModeByNode[nodeIndex] = isHidden
			? DrawNodeMode.Hidden
			: resolveBaseDrawMode(metrics);
		if (changesVisibility) {
			updateContentVisibility(
				record,
				docCaches,
				existingNode,
				filterLookup,
				localBoundsCache,
			);
		}

		if (existingNode.kind === "container" && isGroup(rawElement)) {
			const updatedContainer: StaticDrawNode = {
				kind: "container",
				nodeIndex,
				groupId: rawElement.id,
				requiresIsolation: metrics.requiresContainerIsolation,
				isolatesBeyondClip: metrics.isolatesBeyondClip,
				knockout: rawElement.compositionMode === "knockout",
				backdropSampleDistance: metrics.backdropSampleDistance,
				hasBackdropDependency: metrics.hasBackdropDependency,
				dependencyIds: metrics.dependencyIds,
				children: existingNode.children,
			};
			replaceNodeReference(record, nodeIndex, updatedContainer);
			updateContainsBlend(record, updatedContainer);
			// The transform of the group may have changed, which moves what is inside.
			const groupMatrix = placeGroupContent(parentMatrix, rawElement);
			updateSubtreeTransforms(
				record,
				docCaches,
				updatedContainer.children,
				groupMatrix,
				filterLookup,
				localBoundsCache,
			);
			recomputeContainerBounds(
				record,
				updatedContainer,
				filterLookup,
				localBoundsCache,
			);
		} else {
			const updatedElement: StaticDrawNode = {
				kind: "element",
				nodeIndex,
				elementId: rawElement.id,
				backdropSampleDistance: metrics.backdropSampleDistance,
				hasBackdropDependency: metrics.hasBackdropDependency,
				dependencyIds: metrics.dependencyIds,
			};
			replaceNodeReference(record, nodeIndex, updatedElement);
			updateContainsBlend(record, updatedElement);
			updateElementBounds(
				record,
				updatedElement,
				filterLookup,
				localBoundsCache,
			);
		}

		for (
			let index = parentNodeByNode[nodeIndex];
			index >= 0 && !staleContainers.has(index);
			index = parentNodeByNode[index]
		) {
			staleContainers.add(index);
		}
	}
	// The nodes inside a container come after it.
	for (const index of [...staleContainers].sort((a, b) => b - a)) {
		const container = nodesByIndex[index];
		if (container.kind !== "container") continue;
		updateContainsBlend(record, container);
		recomputeContainerBounds(record, container, filterLookup, localBoundsCache);
	}

	updateMaskContentTransforms(
		record,
		docCaches,
		filterLookup,
		localBoundsCache,
	);
	rememberTextBounds(record, localBoundsCache);
	record.objectsRef = document.objects;
}

/** Write `containsBlendByNode` of `node`. Its children must be up to date. */
function updateContainsBlend(
	record: MutableStructureRecord,
	node: StaticDrawNode,
): void {
	const element = getStoredElement(record, node);
	if (!element) return;
	record.containsBlendByNode[node.nodeIndex] = Number(
		!isHiddenNode(record, node) &&
			(blendsWithBackdrop(element, record.elementsMap) ||
				(node.kind === "container" &&
					!(isGroup(element) && element.isolated) &&
					node.children.some(
						(child) => record.containsBlendByNode[child.nodeIndex] === 1,
					))),
	);
}

function isHiddenNode(
	{ unculledDrawModeByNode }: MutableStructureRecord,
	{ nodeIndex }: StaticDrawNode,
): boolean {
	return unculledDrawModeByNode[nodeIndex] === DrawNodeMode.Hidden;
}

/**
 * Hide or show what belongs to `node` after its own mode changed: its children,
 * the content of its mask and the sources of a repeat. The bounds of the
 * children and of the mask content are left to the caller.
 */
function updateContentVisibility(
	record: MutableStructureRecord,
	docCaches: DocumentCaches,
	node: StaticDrawNode,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache,
): void {
	const isHidden = isHiddenNode(record, node);
	const updateNodes = (nodes: readonly StaticDrawNode[]): void => {
		for (const child of nodes) {
			const element = getStoredElement(record, child);
			if (!element) continue;
			record.insideHiddenByNode[child.nodeIndex] = Number(isHidden);
			record.unculledDrawModeByNode[child.nodeIndex] =
				isHidden || !isShown(element)
					? DrawNodeMode.Hidden
					: resolveBaseDrawMode(classifyNodeMetrics(element, filterLookup));
			updateContentVisibility(
				record,
				docCaches,
				child,
				filterLookup,
				localBoundsCache,
			);
			updateContainsBlend(record, child);
		}
	};

	if (node.kind === "container") updateNodes(node.children);
	const id = node.kind === "container" ? node.groupId : node.elementId;
	updateNodes(record.maskContentByOwner.get(id)?.nodes ?? []);
	const repeatSources = record.repeatSourcesById.get(id);
	if (!repeatSources) return;
	updateNodes(repeatSources);
	updateSubtreeTransforms(
		record,
		docCaches,
		repeatSources,
		null,
		filterLookup,
		localBoundsCache,
	);
}

/** Place the content of every object mask under its owner's current transform. */
function updateMaskContentTransforms(
	record: MutableStructureRecord,
	docCaches: DocumentCaches,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache | undefined,
): void {
	for (const [
		ownerId,
		{ ownerNodeIndex, nodes },
	] of record.maskContentByOwner) {
		const owner = record.elementsMap.get(ownerId);
		if (!owner) continue;
		updateSubtreeTransforms(
			record,
			docCaches,
			nodes,
			placeElement(record.parentMatrixByNode[ownerNodeIndex] ?? null, owner),
			filterLookup,
			localBoundsCache,
		);
	}
}

function replaceNodeReference(
	record: MutableStructureRecord,
	nodeIndex: number,
	replacement: StaticDrawNode,
): void {
	const previous = record.nodesByIndex[nodeIndex];
	record.nodesByIndex[nodeIndex] = replacement;
	const parent = record.nodesByIndex[record.parentNodeByNode[nodeIndex]];
	if (parent?.kind === "container") {
		const children = parent.children as StaticDrawNode[];
		children[findNodePosition(children, nodeIndex)] = replacement;
		return;
	}
	const rootLists =
		nodeIndex < record.maskContentStartIndex
			? [record.rootNodes]
			: [
					...record.maskContentByOwner.values().map(({ nodes }) => nodes),
					...record.defContentById.values(),
					...record.repeatSourcesById.values(),
				];
	for (const nodes of rootLists) {
		const position = findNodePosition(nodes, nodeIndex);
		if (nodes[position] !== previous) continue;
		nodes[position] = replacement;
		return;
	}
}

/** Position of the first of the siblings `nodes`, whose indices ascend, that
 *  does not come before `nodeIndex`. */
function findNodePosition(
	nodes: readonly StaticDrawNode[],
	nodeIndex: number,
): number {
	let low = 0;
	let high = nodes.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (nodes[middle].nodeIndex < nodeIndex) low = middle + 1;
		else high = middle;
	}
	return low;
}

function updateSubtreeTransforms(
	record: MutableStructureRecord,
	docCaches: DocumentCaches,
	nodes: readonly StaticDrawNode[],
	containerMatrix: ElementTransform | null,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache | undefined,
): void {
	for (const child of nodes) {
		// The stroke of a clip path is a sibling of its clip group, which
		// places it.
		const stroke = record.clipStrokesByNode.get(child.nodeIndex);
		const strokeOwner =
			stroke && docCaches.clipPathStrokes.getClipGroupOfStroke(stroke);
		const parentMatrix = strokeOwner
			? placeElement(containerMatrix, strokeOwner)
			: containerMatrix;
		record.parentMatrixByNode[child.nodeIndex] = parentMatrix;
		if (child.kind === "container") {
			const groupObj = record.elementsMap.get(child.groupId);
			const nextMatrix = groupObj
				? placeGroupContent(containerMatrix, groupObj)
				: containerMatrix;
			updateSubtreeTransforms(
				record,
				docCaches,
				child.children,
				nextMatrix,
				filterLookup,
				localBoundsCache,
			);
			recomputeContainerBounds(record, child, filterLookup, localBoundsCache);
		} else {
			updateElementBounds(record, child, filterLookup, localBoundsCache);
		}
	}
}

/** Write the bounds of a leaf element under its current parent transform. */
function updateElementBounds(
	record: MutableStructureRecord,
	node: StaticDrawNode,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache | undefined,
): void {
	const { nodeIndex } = node;
	const element = getStoredElement(record, node);
	if (!element) return;
	writeBoundsSlot(
		record.expandedWorldBoundsByNode,
		nodeIndex,
		isHiddenNode(record, node)
			? null
			: computeElementExpandedWorldBounds(
					withInheritedPreFilters(
						element,
						record.inheritedPreFiltersByNode[nodeIndex],
					),
					record.elementsMap,
					filterLookup,
					localBoundsCache,
					record.parentMatrixByNode[nodeIndex],
				),
	);
}

/** The matrix of what is inside `group`, null when nothing places it. */
function placeGroupContent(
	parentMatrix: ElementTransform | null,
	group: AnyArtObject,
): ElementTransform | null {
	return parentMatrix === null && isIdentityTransform(group.transform)
		? null
		: placeElement(parentMatrix, group);
}

function recomputeContainerBounds(
	record: MutableStructureRecord,
	container: Extract<StaticDrawNode, { kind: "container" }>,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache | undefined,
): void {
	if (isHiddenNode(record, container)) {
		writeBoundsSlot(
			record.expandedWorldBoundsByNode,
			container.nodeIndex,
			null,
		);
		return;
	}
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	const b = record.expandedWorldBoundsByNode;

	for (const child of container.children) {
		const off = child.nodeIndex * 4;
		const cMinX = b[off];
		if (Number.isNaN(cMinX)) continue;
		const cMinY = b[off + 1];
		const cMaxX = b[off + 2];
		const cMaxY = b[off + 3];
		if (cMinX < minX) minX = cMinX;
		if (cMinY < minY) minY = cMinY;
		if (cMaxX > maxX) maxX = cMaxX;
		if (cMaxY > maxY) maxY = cMaxY;
	}

	const group = record.elementsMap.get(container.groupId);
	const ownBounds =
		group && isGroup(group)
			? computeGroupPaintBounds(
					group,
					record.inheritedPreFiltersByNode[container.nodeIndex],
					record.elementsMap,
					filterLookup,
					localBoundsCache,
					record.parentMatrixByNode[container.nodeIndex],
				)
			: null;
	if (ownBounds) {
		minX = Math.min(minX, ownBounds.minX);
		minY = Math.min(minY, ownBounds.minY);
		maxX = Math.max(maxX, ownBounds.maxX);
		maxY = Math.max(maxY, ownBounds.maxY);
	}

	writeBoundsSlot(
		b,
		container.nodeIndex,
		minX <= maxX && minY <= maxY
			? expandByFilters(
					{ minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
					group,
					filterLookup ?? NO_FILTERS,
				)
			: null,
	);
}

function buildStructureRecord(
	document: Document,
	docCaches: DocumentCaches,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache,
	reusableElementsMap: Map<string, AnyArtObject> | undefined,
): MutableStructureRecord {
	const elementsMap =
		reusableElementsMap ??
		new Map(
			Object.values(document.objects).map((object) => [
				object.id,
				docCaches.expandAppearancePresets(object),
			]),
		);
	const blendPartIds = new Set<string>();
	const textIds = new Set<string>();
	for (const element of elementsMap.values()) {
		if (isBlend(element)) {
			blendPartIds.add(element.id);
			for (const keyId of element.objectIds) blendPartIds.add(keyId);
		} else if (element.type === "text") {
			textIds.add(element.id);
		}
	}
	if (filterLookup) {
		hoistBlendAppearances(docCaches, elementsMap, elementsMap, filterLookup);
	}
	const usedDefIds = collectDefIdsInUse(document, elementsMap, filterLookup);

	const shownLayers = collectShownLayers(document);
	const { layerRoots, ...nodes } = buildNodeTable(
		document,
		docCaches,
		filterLookup,
		localBoundsCache,
		{
			baseNodeIndex: 0,
			elementsMap,
			ownElements: elementsMap,
			takenIds: null,
			layerElements: shownLayers.map(({ elementIds }) =>
				elementIds.flatMap((id) => elementsMap.get(id) ?? []),
			),
			usedDefIds,
			bakedDefIds: [...usedDefIds.patternIds, ...usedDefIds.brushIds],
		},
	);

	const rootNodes: StaticDrawNode[] = [];
	const layers: PlannedLayerSlice[] = [];
	for (const [index, layer] of shownLayers.entries()) {
		const rootStartIndex = rootNodes.length;
		for (const node of layerRoots[index].nodes) rootNodes.push(node);
		layers.push({
			layerId: layer.id,
			rootStartIndex,
			rootEndIndex: rootNodes.length,
			...describeLayerCompositing(layer, layerRoots[index].hasCompositionMode),
		});
	}

	const hasArtboards = document.artboards.length > 0;
	const record: MutableStructureRecord = {
		...nodes,
		objectsRef: document.objects,
		presetsRevision: docCaches.appearancePresetsRevision,
		layerTreeRef: document.layerTree,
		layerNodesRef: document.layerNodes,
		artboardsLen: document.artboards.length,
		elementsMap,
		rootNodes,
		layers,
		hasArtboards,
		defaultClearColor: hasArtboards
			? ARTBOARD_CANVAS_CLEAR
			: INFINITE_CANVAS_CLEAR,
		blendPartIds,
		textIds,
		appliedTextBounds: new Map(),
	};
	rememberTextBounds(record, localBoundsCache);
	return record;
}

function describeLayerCompositing(
	{ opacity, blendMode = "normal" }: Pick<Layer, "opacity" | "blendMode">,
	hasCompositionMode: boolean,
): Pick<
	PlannedLayerSlice,
	"opacity" | "blendMode" | "hasCompositionMode" | "requiresLayerIsolation"
> {
	return {
		opacity,
		blendMode,
		hasCompositionMode,
		requiresLayerIsolation: blendMode !== "normal" || hasCompositionMode,
	};
}

function getEmptyTransientPlan(
	structure: DocumentPlanStructure,
): TransientPlan {
	const known = emptyTransientPlans.get(structure);
	if (known) return known;
	const baseNodeIndex = structure.nodesByIndex.length;
	const plan: TransientPlan = {
		baseNodeIndex,
		nodesByIndex: [],
		transformSlotByNode: new Uint32Array(),
		nodeIndexById: new Map(),
		elementsMap: structure.elementsMap,
		expandedWorldBoundsByNode: new Float32Array(),
		subtreeEndByNode: new Uint32Array(),
		parentNodeByNode: new Int32Array(),
		clipStrokesByNode: new Map(),
		usedDefIds: NO_DEFS,
		defContentById: new Map(),
		repeatSourcesById: new Map(),
		parentMatrixByNode: [],
		inheritedPreFiltersByNode: [],
		unculledDrawModeByNode: new Uint8Array(),
		containsBlendByNode: new Uint8Array(),
		axisTextNodes: [],
		meshNodes: [],
		maskedNodes: [],
		maskContentByOwner: new Map(),
		maskContentStartIndex: baseNodeIndex,
		detachedStartIndex: baseNodeIndex,
		byLayer: new Map(),
		isolatedLayerIds: new Set(),
	};
	emptyTransientPlans.set(structure, plan);
	return plan;
}

function buildTransientPlan(
	document: Document,
	structure: DocumentPlanStructure,
	docCaches: DocumentCaches,
	transientElements: TransientElements,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache,
): TransientPlan {
	const ownElements = new Map<string, AnyArtObject>();
	const elementsByLayer = new Map<string, AnyArtObject[]>();
	for (const entry of transientElements.values()) {
		const { layerId, topLevel } = entry;
		if (structure.elementsMap.has(entry.element.id)) continue;
		const element = docCaches.expandAppearancePresets(entry.element);
		ownElements.set(element.id, element);
		if (topLevel === false) continue;
		const siblings = elementsByLayer.get(layerId);
		if (siblings) siblings.push(element);
		else elementsByLayer.set(layerId, [element]);
	}
	const elementsMap = joinMaps(structure.elementsMap, ownElements);
	if (filterLookup) {
		hoistBlendAppearances(docCaches, ownElements, elementsMap, filterLookup);
	}
	const usedDefIds = collectDefIdsInUse(document, ownElements, filterLookup);

	const layerIds = structure.layers
		.map(({ layerId }) => layerId)
		.filter((id) => elementsByLayer.has(id));
	const { layerRoots, ...nodes } = buildNodeTable(
		document,
		docCaches,
		filterLookup,
		localBoundsCache,
		{
			baseNodeIndex: structure.nodesByIndex.length,
			elementsMap,
			ownElements,
			takenIds: structure.nodeIndexById,
			layerElements: layerIds.map((id) => elementsByLayer.get(id) ?? []),
			usedDefIds,
			bakedDefIds: [...usedDefIds.patternIds, ...usedDefIds.brushIds].filter(
				(id) => !structure.defContentById.has(id),
			),
		},
	);
	return {
		...nodes,
		byLayer: new Map(
			layerIds.map((id, index) => [id, layerRoots[index].nodes]),
		),
		isolatedLayerIds: new Set(
			layerIds.filter((_, index) => layerRoots[index].hasCompositionMode),
		),
	};
}

/** Where the nodes of a table come from. */
interface NodeSource {
	readonly baseNodeIndex: number;
	/** Every object that an id can refer to. */
	readonly elementsMap: ReadonlyMap<string, AnyArtObject>;
	/** The objects that the source adds to the ones before it. */
	readonly ownElements: ReadonlyMap<string, AnyArtObject>;
	/** Ids that have a node in another table, null when there is none. */
	readonly takenIds: Pick<ReadonlyMap<string, number>, "has"> | null;
	/** What to draw into each layer, in its order. */
	readonly layerElements: readonly (readonly AnyArtObject[])[];
	readonly usedDefIds: UsedDefIds;
	/** The defs whose content no other table holds. */
	readonly bakedDefIds: readonly string[];
}

/** Walk the objects of `source` and everything they are drawn from. */
function buildNodeTable(
	document: Document,
	docCaches: DocumentCaches,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache,
	source: NodeSource,
) {
	const { baseNodeIndex, elementsMap, takenIds } = source;
	/** Paths that a text runs along. The text draws their appearances. */
	const textAxisPathIds = new Set<string>();
	for (const element of source.ownElements.values()) {
		if (element.type === "text" && element.axisBinding) {
			textAxisPathIds.add(element.axisBinding.pathObjectId);
		}
	}
	// A transient element changes under the same id, so its bounds are not kept.
	const selectBoundsCache = (id: string): LocalBoundsCache | undefined =>
		takenIds && source.ownElements.has(id) ? undefined : localBoundsCache;

	const capacity = source.ownElements.size + 1;
	const nodesByIndex: StaticDrawNode[] = [];
	const nodeIndexById = new Map<string, number>();

	let slotBuf = new Uint32Array(capacity);
	let boundsBuf = new Float32Array(capacity * 4);
	let subtreeEndBuf = new Uint32Array(capacity);
	let parentBuf = new Int32Array(capacity);
	const parentMatrixByNode: Array<ElementTransform | null> = [];
	const inheritedPreFiltersByNode: Array<Filter[] | undefined> = [];
	let baseModeBuf = new Uint8Array(capacity);
	let containsBlendBuf = new Uint8Array(capacity);
	let insideHiddenBuf = new Uint8Array(capacity);
	const repeatNodes: MaskedNode[] = [];
	const clipStrokesByNode = new Map<number, AnyArtObject>();
	const clipStrokeSourceIds = new Set<string>();
	const unionSourceIds = new Set<string>();
	const dependentNodesBySource = new Map<string, number[]>();
	const axisTextNodes: number[] = [];
	const meshNodes: number[] = [];
	const maskedNodes: MaskedNode[] = [];
	const maskOwnerNodeIndices: MaskedNode[] = [];
	let maskDepth = 0;
	let currentDefId: string | null = null;
	let hasCompositionMode = false;
	const preFilterAnswers = filterLookup
		? new Map<AnyArtObject, boolean>()
		: undefined;

	const addDependentNode = (sourceId: string, nodeIndex: number): void => {
		const dependents = dependentNodesBySource.get(sourceId);
		if (dependents) dependents.push(nodeIndex);
		else dependentNodesBySource.set(sourceId, [nodeIndex]);
	};

	const ensureNodeCapacity = (idx: number): void => {
		if (idx < slotBuf.length) return;
		const nextCap = Math.max(idx + 1, slotBuf.length * 2);
		const nextSlots = new Uint32Array(nextCap);
		nextSlots.set(slotBuf);
		slotBuf = nextSlots;

		const nextBounds = new Float32Array(nextCap * 4);
		nextBounds.set(boundsBuf);
		boundsBuf = nextBounds;

		const nextEnd = new Uint32Array(nextCap);
		nextEnd.set(subtreeEndBuf);
		subtreeEndBuf = nextEnd;

		const nextParents = new Int32Array(nextCap);
		nextParents.set(parentBuf);
		parentBuf = nextParents;

		const nextModes = new Uint8Array(nextCap);
		nextModes.set(baseModeBuf);
		baseModeBuf = nextModes;

		const nextBlends = new Uint8Array(nextCap);
		nextBlends.set(containsBlendBuf);
		containsBlendBuf = nextBlends;

		const nextInsideHidden = new Uint8Array(nextCap);
		nextInsideHidden.set(insideHiddenBuf);
		insideHiddenBuf = nextInsideHidden;
	};

	const walkNode = (
		rawElement: AnyArtObject,
		parentNodeIndex: number,
		parentMatrix: ElementTransform | null,
		inheritedPre: Filter[] | undefined,
		isInsideHidden: boolean,
		slotOwnerId = rawElement.id,
	): StaticDrawNode | null => {
		const values = readNodeRebuildValues(
			rawElement,
			inheritedPre,
			filterLookup,
		);
		if (values.isGuide || textAxisPathIds.has(rawElement.id)) {
			return null;
		}
		// An object is drawn once: another table may hold it, and a damaged document
		// may refer to it in a cycle.
		if (nodeIndexById.has(rawElement.id) || takenIds?.has(rawElement.id)) {
			return null;
		}

		const row = nodesByIndex.length;
		const nodeIndex = baseNodeIndex + row;
		ensureNodeCapacity(row);
		nodeIndexById.set(rawElement.id, nodeIndex);

		const slot = docCaches.getOrAssignElementSlot(slotOwnerId);
		const isHidden = isInsideHidden || !isShown(rawElement);
		if (values.compositionMode !== "normal" && !isHidden) {
			hasCompositionMode = true;
		}
		if (values.maskElementIds.length > 0) {
			maskOwnerNodeIndices.push({
				nodeIndex,
				maskDepth,
				defId: currentDefId,
			});
			maskedNodes.push({
				nodeIndex,
				maskDepth,
				defId: currentDefId,
			});
		} else if (values.clipPathId !== null) {
			maskedNodes.push({
				nodeIndex,
				maskDepth,
				defId: currentDefId,
			});
		}
		const metrics = classifyNodeMetrics(rawElement, filterLookup);
		const baseMode = isHidden
			? DrawNodeMode.Hidden
			: resolveBaseDrawMode(metrics);

		// Reserve slot at `nodeIndex` before recursing into children so pre-order
		// indices make every container subtree a contiguous `[nodeIndex..subtreeEnd]` range.
		nodesByIndex.push(null as unknown as StaticDrawNode);
		slotBuf[row] = slot;
		const bOff = row * 4;
		boundsBuf[bOff] = Number.NaN;
		subtreeEndBuf[row] = nodeIndex;
		parentBuf[row] = parentNodeIndex;
		parentMatrixByNode.push(parentMatrix);
		inheritedPreFiltersByNode.push(inheritedPre);
		baseModeBuf[row] = baseMode;
		insideHiddenBuf[row] = Number(isInsideHidden);

		if (isGroup(rawElement)) {
			const nextMatrix = placeGroupContent(parentMatrix, rawElement);
			const children: StaticDrawNode[] = [];
			let minX = Number.POSITIVE_INFINITY;
			let minY = Number.POSITIVE_INFINITY;
			let maxX = Number.NEGATIVE_INFINITY;
			let maxY = Number.NEGATIVE_INFINITY;

			const contentChildren = values.childIds
				.filter((id) => id !== values.clipPathId)
				.map((id) => elementsMap.get(id))
				.filter((child) => child !== undefined);
			const drawnChildren = values.hasPathUnion
				? filterGroupPassThroughChildren(
						rawElement,
						contentChildren,
						elementsMap,
					)
				: contentChildren;
			if (values.hasPathUnion) {
				collectSubtreeIds(contentChildren, elementsMap, unionSourceIds);
			}
			for (const childObj of drawnChildren) {
				const childNode = walkNode(
					childObj,
					nodeIndex,
					nextMatrix,
					values.passedPreFilters,
					isHidden,
				);
				if (!childNode) continue;
				children.push(childNode);
				const strokeNode = walkClipStroke(
					childObj,
					nodeIndex,
					nextMatrix,
					isHidden,
				);
				if (strokeNode) children.push(strokeNode);
			}
			let childBlends = false;
			for (const child of children) {
				const childRow = child.nodeIndex - baseNodeIndex;
				childBlends ||= containsBlendBuf[childRow] === 1;
				const cOff = childRow * 4;
				const cMinX = boundsBuf[cOff];
				if (Number.isNaN(cMinX)) continue;
				minX = Math.min(minX, cMinX);
				minY = Math.min(minY, boundsBuf[cOff + 1]);
				maxX = Math.max(maxX, boundsBuf[cOff + 2]);
				maxY = Math.max(maxY, boundsBuf[cOff + 3]);
			}

			const ownBounds = isHidden
				? null
				: computeGroupPaintBounds(
						rawElement,
						inheritedPre,
						elementsMap,
						filterLookup,
						selectBoundsCache(rawElement.id),
						parentMatrix,
						preFilterAnswers,
					);
			if (ownBounds) {
				minX = Math.min(minX, ownBounds.minX);
				minY = Math.min(minY, ownBounds.minY);
				maxX = Math.max(maxX, ownBounds.maxX);
				maxY = Math.max(maxY, ownBounds.maxY);
			}

			if (minX <= maxX && minY <= maxY) {
				writeBoundsSlot(
					boundsBuf,
					row,
					expandByFilters(
						{
							minX,
							minY,
							maxX,
							maxY,
							width: maxX - minX,
							height: maxY - minY,
						},
						rawElement,
						filterLookup ?? NO_FILTERS,
					),
				);
			}

			containsBlendBuf[row] = Number(
				!isHidden &&
					(blendsWithBackdrop(rawElement, elementsMap) ||
						(!rawElement.isolated && childBlends)),
			);
			subtreeEndBuf[row] = baseNodeIndex + nodesByIndex.length - 1;
			const containerNode: StaticDrawNode = {
				kind: "container",
				nodeIndex,
				groupId: rawElement.id,
				requiresIsolation: metrics.requiresContainerIsolation,
				isolatesBeyondClip: metrics.isolatesBeyondClip,
				knockout: rawElement.compositionMode === "knockout",
				backdropSampleDistance: metrics.backdropSampleDistance,
				hasBackdropDependency: metrics.hasBackdropDependency,
				dependencyIds: metrics.dependencyIds,
				children,
			};
			nodesByIndex[row] = containerNode;
			for (const id of collectClipSourceIds(rawElement, elementsMap)) {
				addDependentNode(id, nodeIndex);
			}
			return containerNode;
		}

		const placedElement = inheritedPre
			? withInheritedPreFilters(rawElement, inheritedPre)
			: rawElement;
		const bbox = isHidden
			? null
			: computeElementExpandedWorldBounds(
					placedElement,
					elementsMap,
					filterLookup,
					selectBoundsCache(rawElement.id),
					parentMatrix,
					preFilterAnswers,
				);
		if (bbox) {
			boundsBuf[bOff] = bbox.minX;
			boundsBuf[bOff + 1] = bbox.minY;
			boundsBuf[bOff + 2] = bbox.maxX;
			boundsBuf[bOff + 3] = bbox.maxY;
		}

		if (values.childIds.length > 0 || values.axisPathId !== null) {
			for (const sourceId of collectShapeSourceIds(rawElement, elementsMap)) {
				addDependentNode(sourceId, nodeIndex);
			}
		}

		const elementNode: StaticDrawNode = {
			kind: "element",
			nodeIndex,
			elementId: rawElement.id,
			backdropSampleDistance: metrics.backdropSampleDistance,
			hasBackdropDependency: metrics.hasBackdropDependency,
			// A stroke that shares the slot of its clip path moves with it.
			dependencyIds:
				slotOwnerId === rawElement.id
					? metrics.dependencyIds
					: [...metrics.dependencyIds, slotOwnerId],
		};
		nodesByIndex[row] = elementNode;
		containsBlendBuf[row] = Number(
			!isHidden && blendsWithBackdrop(rawElement, elementsMap),
		);
		if (values.axisPathId !== null) axisTextNodes.push(nodeIndex);
		if (values.type === "mesh") meshNodes.push(nodeIndex);
		if (values.type === "repeat")
			repeatNodes.push({
				nodeIndex,
				maskDepth,
				defId: currentDefId,
			});
		return elementNode;
	};

	/**
	 * Add the stroke of a clip group's clip path right after the group. It
	 * shares the transform slot of the clip path, which is not drawn itself.
	 */
	const walkClipStroke = (
		group: AnyArtObject,
		parentNodeIndex: number,
		parentMatrix: ElementTransform | null,
		isInsideHidden: boolean,
	): StaticDrawNode | null => {
		if (!isGroup(group) || group.clipPathId == null) return null;
		const stroke = docCaches.clipPathStrokes.getStrokeElement(group, (id) =>
			elementsMap.get(id),
		);
		if (!stroke) return null;
		clipStrokeSourceIds.add(group.id);
		for (const id of collectClipSourceIds(group, elementsMap)) {
			clipStrokeSourceIds.add(id);
		}
		const node = walkNode(
			stroke,
			parentNodeIndex,
			placeElement(parentMatrix, group),
			undefined,
			isInsideHidden,
			group.clipPathId,
		);
		if (node) clipStrokesByNode.set(node.nodeIndex, stroke);
		return node;
	};

	/** Add objects that are drawn on their own, at the place they are stored. */
	const walkStoredNodes = (
		elements: readonly AnyArtObject[],
		isInsideHidden = false,
	): StaticDrawNode[] =>
		elements.flatMap((element) => {
			const node = walkNode(element, -1, null, undefined, isInsideHidden);
			if (!node) return [];
			const strokeNode = walkClipStroke(element, -1, null, isInsideHidden);
			return strokeNode ? [node, strokeNode] : [node];
		});
	const resolveElements = (ids: readonly string[]): AnyArtObject[] =>
		ids.flatMap((id) => elementsMap.get(id) ?? []);
	const getOwner = (nodeIndex: number): AnyArtObject | undefined =>
		getStoredElement(
			{ elementsMap, clipStrokesByNode },
			nodesByIndex[nodeIndex - baseNodeIndex],
		);

	const isHiddenOwner = (nodeIndex: number): boolean =>
		baseModeBuf[nodeIndex - baseNodeIndex] === DrawNodeMode.Hidden;

	const layerRoots = source.layerElements.map((elements) => {
		hasCompositionMode = false;
		return { nodes: walkStoredNodes(elements), hasCompositionMode };
	});

	const maskContentStartIndex = baseNodeIndex + nodesByIndex.length;
	const maskContentByOwner = new Map<string, MutableMaskContent>();
	const walkMaskContent = ({
		nodeIndex: ownerNodeIndex,
		maskDepth: ownerDepth,
		defId,
	}: MaskedNode): void => {
		const owner = getOwner(ownerNodeIndex);
		if (!owner?.mask) return;
		maskDepth = ownerDepth + 1;
		currentDefId = defId;
		const contentMatrix = placeElement(
			parentMatrixByNode[ownerNodeIndex - baseNodeIndex],
			owner,
		);
		const isInsideHidden = isHiddenOwner(ownerNodeIndex);
		const nodes: StaticDrawNode[] = [];
		for (const id of owner.mask.elementIds) {
			const source = elementsMap.get(id);
			if (!source) continue;
			const node = walkNode(
				source,
				-1,
				contentMatrix,
				undefined,
				isInsideHidden,
			);
			if (!node) continue;
			nodes.push(node);
			const strokeNode = walkClipStroke(
				source,
				-1,
				contentMatrix,
				isInsideHidden,
			);
			if (strokeNode) nodes.push(strokeNode);
		}
		maskContentByOwner.set(owner.id, { ownerNodeIndex, nodes });
	};
	// Walking mask content can add owners of nested masks to the end of the list.
	for (const owner of maskOwnerNodeIndices) walkMaskContent(owner);

	const detachedStartIndex = baseNodeIndex + nodesByIndex.length;
	const layerMaskOwnerCount = maskOwnerNodeIndices.length;
	maskDepth = 0;
	const defContentById = new Map<string, StaticDrawNode[]>();
	for (const defId of new Set(source.bakedDefIds)) {
		currentDefId = defId;
		defContentById.set(
			defId,
			walkStoredNodes(
				resolveElements(document.defs?.[defId]?.rootElementIds ?? []),
			),
		);
	}
	const repeatSourcesById = new Map<string, StaticDrawNode[]>();
	// Sources can hold masks and further repeats, and mask content can too.
	let ownerIndex = layerMaskOwnerCount;
	let repeatIndex = 0;
	while (
		ownerIndex < maskOwnerNodeIndices.length ||
		repeatIndex < repeatNodes.length
	) {
		if (ownerIndex < maskOwnerNodeIndices.length) {
			walkMaskContent(maskOwnerNodeIndices[ownerIndex++]);
			continue;
		}
		const {
			nodeIndex,
			maskDepth: repeatDepth,
			defId,
		} = repeatNodes[repeatIndex++];
		const repeat = getOwner(nodeIndex);
		if (!repeat || !isRepeat(repeat)) continue;
		maskDepth = repeatDepth;
		currentDefId = defId;
		repeatSourcesById.set(
			repeat.id,
			walkStoredNodes(
				resolveElements(repeat.sourceIds),
				isHiddenOwner(nodeIndex),
			),
		);
	}

	const finalCount = nodesByIndex.length;
	return {
		baseNodeIndex,
		nodesByIndex,
		transformSlotByNode: slotBuf.subarray(0, finalCount),
		nodeIndexById,
		elementsMap,
		expandedWorldBoundsByNode: boundsBuf.subarray(0, finalCount * 4),
		subtreeEndByNode: subtreeEndBuf.subarray(0, finalCount),
		parentNodeByNode: parentBuf.subarray(0, finalCount),
		clipStrokesByNode,
		usedDefIds: source.usedDefIds,
		defContentById,
		repeatSourcesById,
		parentMatrixByNode,
		inheritedPreFiltersByNode,
		unculledDrawModeByNode: baseModeBuf.subarray(0, finalCount),
		containsBlendByNode: containsBlendBuf.subarray(0, finalCount),
		insideHiddenByNode: insideHiddenBuf.subarray(0, finalCount),
		axisTextNodes,
		meshNodes,
		maskedNodes,
		maskContentByOwner,
		maskContentStartIndex,
		detachedStartIndex,
		layerRoots,
		clipStrokeSourceIds,
		unionSourceIds,
		dependentNodesBySource,
	} satisfies DrawNodeTable & Record<string, unknown>;
}

function collectDefIdsInUse(
	{ defs }: Document,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterLookup: FilterCapabilityLookup | null,
): UsedDefIds {
	return filterLookup && Object.keys(defs ?? {}).length > 0
		? collectUsedDefIds(elementsMap, filterLookup)
		: NO_DEFS;
}

function joinUsedDefIds(a: UsedDefIds, b: UsedDefIds): UsedDefIds {
	if (b.patternIds.size === 0 && b.brushIds.size === 0) return a;
	return {
		patternIds: a.patternIds.union(b.patternIds),
		brushIds: a.brushIds.union(b.brushIds),
	};
}

/** Both maps as one, without a copy. An entry of `first` hides the one that
 *  `second` has under the same key. */
function joinMaps<K, V>(
	first: ReadonlyMap<K, V>,
	second: ReadonlyMap<K, V>,
): ReadonlyMap<K, V> {
	if (second.size === 0) return first;
	function* iterateEntries(): MapIterator<[K, V]> {
		yield* first;
		for (const entry of second) {
			if (!first.has(entry[0])) yield entry;
		}
	}
	const joined: ReadonlyMap<K, V> = {
		get size() {
			const added = second.keys().filter((key) => !first.has(key));
			return first.size + added.toArray().length;
		},
		get: (key) => (first.has(key) ? first.get(key) : second.get(key)),
		has: (key) => first.has(key) || second.has(key),
		forEach: (callback) => {
			for (const [key, value] of iterateEntries()) callback(value, key, joined);
		},
		entries: iterateEntries,
		keys: () => iterateEntries().map(([key]) => key),
		values: () => iterateEntries().map(([, value]) => value),
		[Symbol.iterator]: iterateEntries,
	};
	return joined;
}

interface NodeClassificationMetrics {
	readonly backdropSampleDistance: number;
	readonly hasBackdropDependency: boolean;
	readonly hasBackdropFilter: boolean;
	/** Whether the node is drawn from a texture that is made first. */
	readonly needsBake: boolean;
	/** Whether a leaf element composites as one picture instead of draw by draw. */
	readonly requiresElementSurface: boolean;
	readonly requiresContainerIsolation: boolean;
	readonly isolatesBeyondClip: boolean;
	readonly dependencyIds: readonly string[];
}

interface ExtendedFilterCapabilities extends FilterCapabilities {
	getBackdropFootprint?(
		filter: Filter,
		bounds: { width: number; height: number },
	): number;
	getRenderConfigure?(filter: Filter): {
		needsBackdrop?: boolean;
		needsSourceTexture?: boolean;
	};
}

const SIMPLE_ELEMENT_METRICS: NodeClassificationMetrics = {
	backdropSampleDistance: 0,
	hasBackdropDependency: false,
	hasBackdropFilter: false,
	needsBake: false,
	requiresElementSurface: false,
	requiresContainerIsolation: false,
	isolatesBeyondClip: false,
	dependencyIds: EMPTY_DEPENDENCIES,
};

function classifyNodeMetrics(
	element: AnyArtObject,
	filterLookup: FilterCapabilityLookup | null,
): NodeClassificationMetrics {
	if (
		(!element.filters || element.filters.length === 0) &&
		element.mask == null &&
		(element.blendMode ?? "normal") === "normal" &&
		(element.compositionMode === undefined ||
			element.compositionMode === "normal") &&
		element.opacity >= 1 &&
		!isGroup(element) &&
		!isRepeat(element) &&
		element.type !== "compound-path" &&
		element.type !== "blend"
	) {
		return SIMPLE_ELEMENT_METRICS;
	}

	const blendMode: BlendMode = element.blendMode ?? "normal";
	const hasCustomComposition = hasOwnCompositionMode(element);
	const hasMask = element.mask != null && element.mask.elementIds.length > 0;
	let dependencyIds: string[] | null = null;

	if (hasMask && element.mask) {
		dependencyIds = [...element.mask.elementIds];
	}
	if (isGroup(element) && element.clipPathId) {
		dependencyIds ??= [];
		dependencyIds.push(element.clipPathId);
	} else if (isRepeat(element) && element.sourceIds.length > 0) {
		dependencyIds ??= [];
		for (const id of element.sourceIds) dependencyIds.push(id);
	} else if (element.type === "compound-path" && element.sources.length > 0) {
		dependencyIds ??= [];
		for (const src of element.sources) dependencyIds.push(src.id);
	} else if (element.type === "blend" && element.objectIds.length > 0) {
		dependencyIds ??= [];
		for (const id of element.objectIds) dependencyIds.push(id);
		if (element.spineSourceId) dependencyIds.push(element.spineSourceId);
	}

	let backdropSampleDistance = 0;
	let hasPostFilter = false;
	let hasBackdropFilter = false;
	let hasIsolatedWash = false;
	let hasAppearanceBlend = false;
	let hasIsolatedSubFilter = false;

	const appearances = localAppearances(element.filters);
	for (let i = 0; i < appearances.length; i++) {
		const filter = appearances[i];
		if (!isFilterEnabled(filter)) continue;

		if (
			filter.processor === "fill" ||
			filter.processor === "stroke" ||
			filter.processor === "content"
		) {
			if ((filter.blendMode ?? "normal") !== "normal") {
				hasAppearanceBlend = true;
			}
			for (const subFilter of filter.subFilters ?? []) {
				if (!isFilterEnabled(subFilter)) continue;
				const handler = filterLookup?.getHandler(subFilter.processor) as
					| ExtendedFilterCapabilities
					| undefined;
				const kind = classifyFilterHandler(handler);
				hasIsolatedSubFilter ||=
					kind === "raster" ||
					(kind === "geometry" &&
						!isGroup(element) &&
						element.type !== "path" &&
						element.type !== "text");
			}
			if (filter.processor === "stroke") {
				const strokeApp = filter as StrokeAppearance;
				const brush = strokeApp.paramData.params.brushSettings;
				if (brush) {
					const req = resolveBrushRenderRequirements(brush);
					if (
						element.type === "path" &&
						(req.mixingEnabled || req.backdropBlurEnabled)
					) {
						hasBackdropFilter = true;
					} else if (req.requiresIsolation) {
						hasIsolatedWash = true;
					}
				}
			}
			continue;
		}

		if (!filterLookup) continue;
		const handler = filterLookup.getHandler(filter.processor) as
			| ExtendedFilterCapabilities
			| undefined;
		if (!handler) continue;

		const kind = classifyFilterHandler(handler);
		if (kind === "raster") {
			if (handler.getBackdropFootprint) {
				const reach = handler.getBackdropFootprint(filter, {
					width: 0,
					height: 0,
				});
				if (reach > backdropSampleDistance) backdropSampleDistance = reach;
			}
			const cfg = handler.getRenderConfigure?.(filter);
			if (cfg?.needsBackdrop || filter.applyToBackdrop) {
				hasBackdropFilter = true;
			} else {
				hasPostFilter = true;
			}
		}
	}

	const hasBackdropDependency =
		hasBackdropFilter || blendMode !== "normal" || hasCustomComposition;
	const groupObj = isGroup(element) ? element : null;
	const appliesMask = hasMask && element.mask?.enabled !== false;
	const isolatesBeyondClip = Boolean(
		groupObj &&
			(groupObj.isolated ||
				groupObj.opacity < 1 ||
				blendMode !== "normal" ||
				hasCustomComposition ||
				appliesMask ||
				hasPostFilter),
	);

	return {
		backdropSampleDistance,
		hasBackdropDependency,
		hasBackdropFilter,
		needsBake:
			isRepeat(element) ||
			hasPostFilter ||
			hasIsolatedSubFilter ||
			(hasIsolatedWash && !groupObj),
		requiresElementSurface:
			!groupObj &&
			(hasAppearanceBlend || blendMode !== "normal" || hasCustomComposition),
		requiresContainerIsolation:
			isolatesBeyondClip || groupObj?.clipPathId != null,
		isolatesBeyondClip,
		dependencyIds: dependencyIds ?? EMPTY_DEPENDENCIES,
	};
}

function resolveBaseDrawMode(
	metrics: NodeClassificationMetrics,
): DrawNodeModeValue {
	if (metrics.hasBackdropFilter) return DrawNodeMode.BackdropBreak;
	if (metrics.needsBake) return DrawNodeMode.PrebakedSurface;
	if (metrics.requiresElementSurface || metrics.requiresContainerIsolation) {
		return DrawNodeMode.OnDemandSurface;
	}
	return DrawNodeMode.Inline;
}

/**
 * Composition mode with which `element` composites onto its parent. A knockout
 * group knocks out only among its own children.
 */
export function getOwnCompositionMode(element: AnyArtObject): CompositionMode {
	return isGroup(element) && element.compositionMode === "knockout"
		? "normal"
		: (element.compositionMode ?? "normal");
}

/** Ids of the clip path of a group and of the objects that it is built from. */
function collectClipSourceIds(
	{ clipPathId }: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): ReadonlySet<string> {
	const ids = new Set<string>();
	const clipPath = clipPathId ? elementsMap.get(clipPathId) : undefined;
	if (clipPathId) ids.add(clipPathId);
	if (!clipPath) return ids;
	for (const id of collectShapeSourceIds(clipPath, elementsMap)) ids.add(id);
	return ids;
}

/** Ids of the objects whose shape a leaf element such as a compound path,
 *  repeat, blend, or mesh is built from. */
function collectShapeSourceIds(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): ReadonlySet<string> {
	const ids = new Set<string>();
	if (element.type === "text" && element.axisBinding) {
		return ids.add(element.axisBinding.pathObjectId);
	}
	if (!getContainerChildIds(element)) return ids;
	collectSubtreeIds([element], elementsMap, ids);
	ids.delete(element.id);
	return ids;
}

/**
 * Put what the layout measured into `localBoundsCache`, and return the texts
 * whose nodes in `record` were computed from other bounds.
 *
 * Text bounds are an estimate until the layout is done. While a changed text is
 * laid out again, its last measured bounds are joined to the estimate, so that
 * a text that shows more than the estimate is not culled.
 */
function applyMeasuredTextBounds(
	localBoundsCache: LocalBoundsCache,
	document: Document,
	docCaches: DocumentCaches,
	record: MutableStructureRecord | undefined,
): ReadonlySet<string> {
	const outdatedIds = new Set<string>();
	let elementsMap: Map<string, AnyArtObject> | null = null;
	for (const [id, { element, localBounds }] of docCaches.measuredTextBounds) {
		const stored = document.objects[id];
		if (!stored) continue;
		const current = docCaches.expandAppearancePresets(stored);
		if (current !== element) {
			if (localBoundsCache.has(id)) continue;
			elementsMap ??= new Map(Object.entries(document.objects));
			const estimate = calculateLocalElementBounds(current, elementsMap);
			localBoundsCache.set(
				id,
				brandLocalBBox(
					unionBounds([{ bounds: estimate }, { bounds: localBounds }]) ??
						localBounds,
				),
			);
			continue;
		}
		localBoundsCache.set(id, localBounds);
		if (!record?.textIds.has(id)) continue;
		const applied = record.appliedTextBounds.get(id);
		if (!applied || !boundsAlmostEqual(applied, localBounds)) {
			outdatedIds.add(id);
		}
	}
	return outdatedIds;
}

function rememberTextBounds(
	record: MutableStructureRecord,
	localBoundsCache: LocalBoundsCache,
): void {
	record.appliedTextBounds.clear();
	for (const id of record.textIds) {
		const bounds = localBoundsCache.get(id);
		if (bounds) record.appliedTextBounds.set(id, bounds);
	}
}

function mergeMeasuredTexts(
	changedElements: ChangedElements | null | undefined,
	measuredTextIds: ReadonlySet<string>,
): ChangedElements | null | undefined {
	if (!changedElements || measuredTextIds.size === 0) return changedElements;
	return {
		...changedElements,
		upserted: new Set([...changedElements.upserted, ...measuredTextIds]),
	};
}

/** Replace the blends in `blendsById` that take over an appearance of a key. */
function hoistBlendAppearances(
	{ hoistedBlends }: DocumentCaches,
	blendsById: Map<string, AnyArtObject>,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterLookup: FilterCapabilityLookup,
): void {
	for (const [id, element] of blendsById) {
		if (!isBlend(element)) continue;
		const keys = element.objectIds.map((keyId) => elementsMap.get(keyId));
		const known = hoistedBlends.get(element);
		if (known?.keys.every((key, index) => key === keys[index])) {
			blendsById.set(id, known.blend);
			continue;
		}
		const blend = hoistBlendKeyAppearances(element, elementsMap, filterLookup);
		hoistedBlends.set(element, { keys, blend });
		blendsById.set(id, blend);
	}
}

/**
 * Remove the cached bounds that a document change makes wrong: those of the
 * changed objects, of what is built from them, and of what contains either.
 */
function dropStaleLocalBounds(
	localBoundsCache: LocalBoundsCache,
	record: MutableStructureRecord,
	changedElements: ChangedElements | null | undefined,
): void {
	if (!changedElements) {
		localBoundsCache.clear();
		return;
	}
	const dropWithAncestors = (nodeIndex: number): void => {
		for (
			let index = nodeIndex;
			index >= 0;
			index = record.parentNodeByNode[index]
		) {
			const node = record.nodesByIndex[index];
			localBoundsCache.delete(
				node.kind === "container" ? node.groupId : node.elementId,
			);
		}
	};
	for (const ids of [changedElements.upserted, changedElements.deleted]) {
		for (const id of ids) {
			localBoundsCache.delete(id);
			const nodeIndex = record.nodeIndexById.get(id);
			if (nodeIndex !== undefined) dropWithAncestors(nodeIndex);
			for (const dependent of record.dependentNodesBySource.get(id) ?? []) {
				const element = getStoredElement(
					record,
					record.nodesByIndex[dependent],
				);
				// Objects between the source and the element hold bounds too.
				for (const sourceId of element
					? isGroup(element)
						? collectClipSourceIds(element, record.elementsMap)
						: collectShapeSourceIds(element, record.elementsMap)
					: []) {
					localBoundsCache.delete(sourceId);
				}
				dropWithAncestors(dependent);
			}
		}
	}
}

/** World bounds of what a group paints on its own outline, or null when it
 *  paints nothing itself. Its strokes can reach past its children. */
function computeGroupPaintBounds(
	group: Group,
	inheritedPreFilters: Filter[] | undefined,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache | undefined,
	parentMatrix: ElementTransform | null,
	preFilterAnswers?: Map<AnyArtObject, boolean>,
): BoundingBox | null {
	if (!hasGroupAppearances(group) && !hasGroupPathUnion(group)) return null;
	const bounds = computeElementWorldBounds(
		withInheritedPreFilters(group, inheritedPreFilters),
		elementsMap,
		filterLookup,
		localBoundsCache,
		parentMatrix,
		preFilterAnswers,
	);
	// `planBoundsOf` counts the strokes of a path union, unless it holds a text.
	if (!bounds || hasGroupPathUnion(group)) return bounds;
	const reach = calculateStrokeReach(group.filters ?? []);
	const placedReach = transformBounds(
		{
			minX: -reach,
			minY: -reach,
			maxX: reach,
			maxY: reach,
			width: reach * 2,
			height: reach * 2,
		},
		placeElement(parentMatrix, group),
	);
	return expandBounds(
		bounds,
		Math.max(placedReach.width, placedReach.height) / 2,
	);
}

function collectSubtreeIds(
	elements: readonly AnyArtObject[],
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	into: Set<string>,
): void {
	for (const element of elements) {
		if (into.has(element.id)) continue;
		into.add(element.id);
		const children = (getContainerChildIds(element) ?? [])
			.map((id) => elementsMap.get(id))
			.filter((child) => child !== undefined);
		collectSubtreeIds(children, elementsMap, into);
	}
}

function hasOwnCompositionMode(element: AnyArtObject): boolean {
	const mode: CompositionMode | undefined = element.compositionMode;
	return mode !== undefined && mode !== "normal";
}

function computeElementWorldBounds(
	placedElement: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache | undefined,
	parentMatrix: ElementTransform | null,
	preFilterAnswers?: Map<AnyArtObject, boolean>,
): BoundingBox | null {
	let bbox: BoundingBox;
	if (
		placedElement.type !== "repeat" &&
		(!filterLookup ||
			!placedElement.filters ||
			placedElement.filters.length === 0)
	) {
		let local = localBoundsCache?.get(placedElement.id);
		if (!local) {
			local = calculateLocalElementBounds(
				placedElement,
				elementsMap,
				localBoundsCache,
			);
			if (localBoundsCache && placedElement.type !== "text") {
				localBoundsCache.set(placedElement.id, local);
			}
		}
		const ownIdentity = isIdentityTransform(placedElement.transform);
		if (parentMatrix === null && ownIdentity) {
			bbox = local;
		} else {
			const placement = ownIdentity
				? (parentMatrix ?? placedElement.transform)
				: placeElement(parentMatrix, placedElement);
			bbox = isIdentityTransform(placement)
				? local
				: transformBounds(local, placement);
		}
	} else {
		bbox = planBoundsOf(
			placedElement,
			elementsMap,
			filterLookup,
			localBoundsCache,
			parentMatrix,
			preFilterAnswers,
		);
	}
	if (
		!Number.isFinite(bbox.minX) ||
		!Number.isFinite(bbox.minY) ||
		!Number.isFinite(bbox.maxX) ||
		!Number.isFinite(bbox.maxY)
	) {
		return null;
	}
	return bbox;
}

/** World bounds of a leaf element together with what its filters add. */
function computeElementExpandedWorldBounds(
	placedElement: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterLookup: FilterCapabilityLookup | null,
	localBoundsCache: LocalBoundsCache | undefined,
	parentMatrix: ElementTransform | null,
	preFilterAnswers?: Map<AnyArtObject, boolean>,
): BoundingBox | null {
	const bounds = computeElementWorldBounds(
		placedElement,
		elementsMap,
		filterLookup,
		localBoundsCache,
		parentMatrix,
		preFilterAnswers,
	);
	return (
		bounds && expandByFilters(bounds, placedElement, filterLookup ?? NO_FILTERS)
	);
}

function writeBoundsSlot(
	expandedWorldBoundsByNode: Float32Array,
	nodeIndex: number,
	bbox: BoundingBox | null,
): void {
	const off = nodeIndex * 4;
	if (!bbox) {
		expandedWorldBoundsByNode[off] = Number.NaN;
		expandedWorldBoundsByNode[off + 1] = 0;
		expandedWorldBoundsByNode[off + 2] = 0;
		expandedWorldBoundsByNode[off + 3] = 0;
		return;
	}
	expandedWorldBoundsByNode[off] = bbox.minX;
	expandedWorldBoundsByNode[off + 1] = bbox.minY;
	expandedWorldBoundsByNode[off + 2] = bbox.maxX;
	expandedWorldBoundsByNode[off + 3] = bbox.maxY;
}

function resolveCullBounds(
	viewport: Viewport,
	options: PlanSceneOptions,
): BoundingBox | null {
	if (options.cullBounds !== undefined) {
		return options.cullBounds;
	}
	const size = options.targetSize;
	if (!size || size.width <= 0 || size.height <= 0) {
		return null;
	}
	const visible = getVisibleWorldBounds(viewport, size.width, size.height);
	return {
		minX: visible.left,
		minY: visible.bottom,
		maxX: visible.right,
		maxY: visible.top,
		width: visible.width,
		height: visible.height,
	};
}

function acquireZeroedDrawModeBuffer(
	provided: Uint8Array | undefined,
	nodeCount: number,
): Uint8Array {
	if (provided && provided.length >= nodeCount) {
		return provided.subarray(0, nodeCount).fill(0);
	}
	return new Uint8Array(nodeCount);
}

/** Write the mode of every node of `table` that `cullBounds` does not hide. */
function populateDrawModes(
	drawModeByNode: Uint8Array,
	{
		baseNodeIndex,
		unculledDrawModeByNode,
		expandedWorldBoundsByNode,
		subtreeEndByNode,
		detachedStartIndex,
	}: DrawNodeTable,
	cullBounds: BoundingBox | null,
): void {
	if (cullBounds === null) {
		drawModeByNode.set(unculledDrawModeByNode);
		return;
	}

	const culledCount = detachedStartIndex - baseNodeIndex;
	drawModeByNode.set(unculledDrawModeByNode.subarray(culledCount), culledCount);

	const cMinX = cullBounds.minX;
	const cMinY = cullBounds.minY;
	const cMaxX = cullBounds.maxX;
	const cMaxY = cullBounds.maxY;

	for (let i = 0; i < culledCount; i++) {
		const off = i * 4;
		const minX = expandedWorldBoundsByNode[off];
		if (Number.isNaN(minX)) {
			// Empty container or unmeasured async element (e.g. text awaiting font load):
			// keep enabled so drawing can trigger measurement / resource load.
			drawModeByNode[i] = unculledDrawModeByNode[i];
			continue;
		}
		const maxX = expandedWorldBoundsByNode[off + 2];
		if (minX > cMaxX || maxX < cMinX) {
			i = subtreeEndByNode[i] - baseNodeIndex;
			continue;
		}
		const minY = expandedWorldBoundsByNode[off + 1];
		const maxY = expandedWorldBoundsByNode[off + 3];
		if (minY > cMaxY || maxY < cMinY) {
			i = subtreeEndByNode[i] - baseNodeIndex;
			continue;
		}

		const end = subtreeEndByNode[i] - baseNodeIndex;
		if (
			end > i &&
			(readsWholeSubtree(unculledDrawModeByNode[i]) ||
				(minX >= cMinX && maxX <= cMaxX && minY >= cMinY && maxY <= cMaxY))
		) {
			// The whole subtree lies inside `cullBounds`, or a filter of the
			// container reads more of it than the view shows.
			drawModeByNode.set(unculledDrawModeByNode.subarray(i, end + 1), i);
			i = end;
			continue;
		}

		drawModeByNode[i] = unculledDrawModeByNode[i];
	}
}

function applyElementFilterMask(
	drawModeByNode: Uint8Array,
	{
		baseNodeIndex,
		nodesByIndex,
		parentNodeByNode,
		subtreeEndByNode,
		maskContentStartIndex,
		clipStrokesByNode,
	}: DrawNodeTable,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	elementFilter: ReadonlySet<string>,
): void {
	const layerContentCount = maskContentStartIndex - baseNodeIndex;
	const keep = new Uint8Array(layerContentCount);
	for (let i = 0; i < layerContentCount; i++) {
		const node = nodesByIndex[i];
		const id = node.kind === "container" ? node.groupId : node.elementId;
		if (!elementFilter.has(id)) continue;

		const end = subtreeEndByNode[i] - baseNodeIndex;
		for (let d = i; d <= end; d++) {
			keep[d] = 1;
		}
		// The stroke of its clip path is the node after it.
		const group = elementsMap.get(id);
		const clipPathId = group && isGroup(group) ? group.clipPathId : null;
		const stroke = clipStrokesByNode.get(baseNodeIndex + end + 1);
		if (clipPathId && stroke?.id === getClipPathStrokeId(clipPathId)) {
			keep[end + 1] = 1;
		}
		// Keep ancestor containers open so traversal reaches this node.
		let ancestor = parentNodeByNode[i] - baseNodeIndex;
		while (ancestor >= 0 && keep[ancestor] === 0) {
			keep[ancestor] = 1;
			ancestor = parentNodeByNode[ancestor] - baseNodeIndex;
		}
	}

	for (let i = 0; i < layerContentCount; i++) {
		if (keep[i] === 0) {
			drawModeByNode[i] = DrawNodeMode.Hidden;
		}
	}
}
