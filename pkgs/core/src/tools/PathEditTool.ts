/**
 * Path Edit Tool
 * Allows editing Bezier control points of path elements
 */

import { BrushStrokeSession } from "../brush/BrushStrokeSession";
import { localAppearances } from "../document/appearancePresets";
import {
	buildImageCornerPathSegments,
	buildImageRoundedOutline,
} from "../document/elementGeometry/imageGeometry";
import { buildMarqueeOverlay } from "../renderer/ui/builders/marquee";
import { buildPathEditOverlay } from "../renderer/ui/builders/pathEdit";
import {
	createFrameHandles,
	type ResizeHandle,
} from "../renderer/ui/builders/resizeHandles";
import { buildSelectionOverlay } from "../renderer/ui/builders/selection";
import { OVERLAY_KEYS } from "../renderer/ui/overlayKeys";
import { OVERLAY_Z, UI_THEME } from "../renderer/ui/theme";
import type {
	ControlPointHandle,
	MarqueeSelectionUIData,
	MeshCageHandle,
	PathEditUIData,
	SelectionUIData,
} from "../renderer/ui/types";
import {
	type AnyArtObject,
	type BezierPoint,
	type BoundingBox,
	type CubicBezierSegment,
	type ElementTransform,
	type FillAppearance,
	getTransform,
	type ImageObject,
	isBlend,
	isIdentityTransform,
	isMesh,
	isPath,
	isVisibleFill,
	type MeshArtObject,
	type Path,
	type PathSegment,
	type Point,
	type Viewport,
} from "../schema";
import { flattenBezierPath } from "../utils/geometry/generate/bezierFlatten";
import { blendKeyOutlines } from "../utils/geometry/generate/blendInterpolation";
import {
	cornerArcMidpointDistance,
	cornerTrimDistance,
} from "../utils/geometry/generate/cornerRadius";
import type { PathRun } from "../utils/geometry/generate/pathOps";
import { bilinearUV } from "../utils/geometry/measure/meshTopology";
import { calculateMeshCoordinateBounds } from "../utils/geometry/measure/pathBounds";
import { expandBounds } from "../utils/geometry/primitives/box";
import {
	getStartAnchor,
	resolveCP1,
	resolveCP2,
	splitIntoSubPaths,
	toRelativeCP1,
	toRelativeCP2,
} from "../utils/geometry/primitives/segment";
import {
	distanceToSegment,
	isPointInPath,
	pointInPolygon,
} from "../utils/geometry/query/hitTest";
import {
	findClosestMeshEdgePoint,
	pointInBezierFace,
} from "../utils/geometry/query/meshHitTest";
import {
	applyMeshHandleFan,
	beginMeshHandleFan,
	collectMeshCPHandles,
	collectMeshEdgeCurves,
	type MeshHandleFanState,
	slideMeshVertex,
	writeMeshCPHandle,
} from "../utils/geometry/reshape/meshHandle";
import {
	deleteMeshVertex,
	rotateDerivedCrossHandles,
	syncDerivedVertices,
} from "../utils/geometry/reshape/meshTopology";
import {
	demoteWarpVertexToDerived,
	promoteWarpVertexToExplicit,
	subdivideWarpFace,
} from "../utils/geometry/reshape/meshWarp";
import { carryProfile, sculptPath } from "../utils/geometry/reshape/pathSculpt";
import {
	createResizeAffine,
	mapSegments,
	mapWithin,
} from "../utils/geometry/reshape/resize";
import { splitSegmentAtIndex } from "../utils/geometry/reshape/segment";
import {
	type Affine2D,
	elementTransformToAffine,
	invertAffine,
} from "../utils/geometry/space/affine";
import {
	applyTransformToPoint,
	composeTransforms,
	inverseTransform,
	inverseTransformVector,
	screenToWorld,
	type WorldBezierSegment,
	worldToScreen,
} from "../utils/geometry/space/coordinates";
import {
	frameCenter,
	type SelectionFrame,
	transformFrame,
	worldFrame,
} from "../utils/geometry/space/selectionFrame";
import {
	getWorldSegments,
	reconstructSegmentsFromWorld,
} from "../utils/geometry/space/worldSegments";
import { matchKey } from "../utils/keyboard";
import { deepClone } from "../utils/lang";
import {
	applyAnchorCPDrag,
	bendSegmentAtT,
	breakDeleteAnchorsFromPath,
	cutPathSegments,
	deleteAnchorFromPath,
	deleteAnchorsFromPath,
	hitTestPathAnchor,
	mapAnchors,
	type PathCutPosition,
	resetAnchorSegmentCPs,
	shiftAnchorAfterDelete,
} from "./pathNodeEditHelpers";
import {
	calculateResizedBounds,
	createSelectionUIData,
	getResizeCursor,
	hitTestResizeHandle,
	hitTestRotationCorner,
	hitTestRotationHandle,
	hitTestRotationZone,
	type ResizedBounds,
	type RotateCornerIndex,
	rotationAbout,
	rotationDragAngle,
} from "./resizeHandleHelper";
import { constrainAxis } from "./SelectTool";
import {
	areCoalescedBatchesEqual,
	dragStartThresholdScreenPx,
	LONG_PRESS_MS,
	type PointerEventData,
	type Tool,
} from "./Tool";
import type { ToolContext } from "./ToolContext";

/** A selected anchor of a path, as the vertex frame transforms it. */
type AnchorRef = {
	pathId: string;
	segmentIndex: number;
	pointType: "start" | "end";
};

/** A path the vertex frame transforms, with its segments at drag start. */
type VertexFrameTarget = {
	pathId: string;
	segments: CubicBezierSegment[];
	anchors: AnchorRef[];
};

/** What a click at the hovering pointer would pick up. */
type HoverTarget = {
	/** Anchor a click would select. */
	handleKey: string | null;
	/** Unselected path or element a click would select. */
	elementId: string | null;
};

/** Shared fields for all handle-drag modes */
type DraggingStateBase = {
	handles: Map<string, ControlPointHandle>;
	startPositions: Map<string, { x: number; y: number }>;
	primaryHandleKey: string;
	/** Handle key clicked at pointerDown (selection is finalized at pointerUp) */
	clickedHandleKey: string;
	shiftKey: boolean;
	hasMoved: boolean;
	/** Drag start world coordinates */
	startX: number;
	startY: number;
	/** Drag start screen coordinates */
	startScreenX: number;
	startScreenY: number;
};

type DragState =
	| { mode: "idle" }
	| (DraggingStateBase & {
			mode: "controlPointDrag";
			/** Whether to mirror cp1/cp2 (determined at pointerDown) */
			mirrorFlags: Map<string, boolean>;
			/** Original world positions of mirror-target CPs at drag start */
			mirrorSources: Map<string, { x: number; y: number }>;
			/** World anchor the dragged CP stems from; Shift snaps around it */
			cpAnchor?: { x: number; y: number };
			/** Alt+anchor drag: pull out tangent CP after resetting CPs */
			anchorCPCreation?: {
				pathId: string;
				segmentIndex: number;
				pointType: "start" | "end";
				anchorX: number;
				anchorY: number;
			};
	  })
	| (DraggingStateBase & {
			mode: "cornerRadiusDrag";
			/** Initial radius values at drag start */
			startRadii: Map<string, number>;
	  })
	| (DraggingStateBase & {
			mode: "superellipseKDrag";
			/** Initial K values at drag start */
			startSuperellipseKs: Map<string, number>;
	  })
	| {
			mode: "segmentBendDrag";
			/** Drag a segment's curve: bend it so the grabbed point follows */
			pathId: string;
			segmentIndex: number;
			/** Bezier parameter of the grabbed point */
			t: number;
			/** Segments at pointerDown; each move bends from these */
			originalSegments: CubicBezierSegment[];
			startX: number;
			startY: number;
			startScreenX: number;
			startScreenY: number;
			hasMoved: boolean;
	  }
	| {
			mode: "faceDragPending";
			/** The selected path whose face was pressed */
			pathId: string;
			startX: number;
			startY: number;
			shiftKey: boolean;
			/** Alt held at pointerDown: duplicate the whole path on first move */
			altKey: boolean;
	  }
	| {
			mode: "faceDrag";
			/** Drag path face to move entire path */
			startX: number;
			startY: number;
			/** World delta already applied to the selected paths */
			appliedDeltaX: number;
			appliedDeltaY: number;
			hasMoved: boolean;
			/** Alt held at pointerDown: duplicate the whole path on first move */
			altKey: boolean;
			/** Whether the alt-drag duplication has already run */
			hasDuplicated: boolean;
	  }
	| {
			mode: "marquee";
			startX: number;
			startY: number;
			shiftKey: boolean;
	  }
	| {
			mode: "pending-lasso";
			startX: number;
			startY: number;
			shiftKey: boolean;
	  }
	| {
			mode: "lasso";
			path: Array<{ x: number; y: number }>;
			shiftKey: boolean;
	  }
	| {
			/** Draw the stroke that reshapes the selected paths. */
			mode: "sculpt";
			/** The stroke so far, smoothed as the pen tool smooths a stroke */
			session: BrushStrokeSession;
			/** The event clock at pointerDown, which sample times count from */
			startTime: number;
			/** The press, replayed as an editing click when the pointer never moved */
			pressEvent: PointerEventData;
			hasMoved: boolean;
			lastCoalescedBatch: PointerEventData["coalesced"];
	  }
	| {
			/**
			 * Whole-element drag for objects without editable vertices (images,
			 * mesh containers, …): the element translates as a unit.
			 */
			mode: "elementDrag";
			elementId: string;
			layerId: string;
			startX: number;
			startY: number;
			originTransform: ElementTransform;
			/** Maps the element's parent space to world; null at the layer root. */
			ancestorT: ElementTransform | null;
			hasMoved: boolean;
	  }
	| {
			mode: "meshVertexDrag";
			meshId: string;
			/** Vertex under the pointer. */
			vertexIndex: number;
			/** Pointer position at drag start, in mesh-local space. */
			startX: number;
			startY: number;
			/**
			 * Pre-drag positions of every vertex moving with this drag (the whole
			 * selection within the mesh), used to apply one shared delta.
			 */
			origins: Array<{ index: number; x: number; y: number }>;
			/** Working copy committed on pointer-up (src is never modified). */
			draft: MeshArtObject;
			hasMoved: boolean;
	  }
	| {
			mode: "meshCpDrag";
			meshId: string;
			vertexIndex: number;
			neighborIndex: number;
			draft: MeshArtObject;
			hasMoved: boolean;
	  }
	| {
			/** Alt-drag on a cage vertex; see {@link MeshHandleFanState}. */
			mode: "meshFanDrag";
			meshId: string;
			vertexIndex: number;
			draft: MeshArtObject;
			hasMoved: boolean;
			fan: MeshHandleFanState;
	  }
	| {
			/** Resize the selected anchors through a vertex frame handle. */
			mode: "vertexFrameResize";
			/** The frame at drag start, padding included. */
			frame: SelectionFrame;
			/** World padding between the anchors and the frame. */
			padding: number;
			handle: ResizeHandle;
			/** The frame's box under the pointer. */
			bounds: ResizedBounds;
			targets: VertexFrameTarget[];
			startX: number;
			startY: number;
			hasMoved: boolean;
	  }
	| {
			/** Turn the selected anchors around the vertex frame's centre. */
			mode: "vertexFrameRotate";
			frame: SelectionFrame;
			center: Point;
			startAngle: number;
			/** Radians turned so far. */
			angle: number;
			targets: VertexFrameTarget[];
			hasMoved: boolean;
	  };

/**
 * What a press on the canvas does in the path edit tool: `edit` selects and
 * drags, `cut` cuts the path under the next click, and `sculpt` draws a
 * stroke that reshapes the selected paths.
 */
export type PathEditMode = "edit" | "cut" | "sculpt";

const NO_HOVER: HoverTarget = { handleKey: null, elementId: null };

export class PathEditTool implements Tool {
	private static HIT_TOLERANCE_SCREEN_PX = 4;
	/** Minimum world-unit distance from vertex to corner-radius handle */
	private static CORNER_HANDLE_MIN_DISTANCE = 20;
	/** Screen-px distance from a cage edge within which a double-click splits it */
	private static MESH_EDGE_SPLIT_TOLERANCE_PX = 8;
	/** Screen-px within which a cut snaps to an existing anchor instead of a segment */
	private static CUT_ANCHOR_TOLERANCE_SCREEN_PX = 8;
	/** Screen-pixel gap between the selected anchors and their vertex frame */
	private static VERTEX_FRAME_PADDING_PX = 12;

	public readonly name = "path-edit";

	private context: ToolContext;
	/** Drag start threshold of the current press, from its pointer type */
	private dragStartThresholdPx = 0;
	private selectedPaths = new Map<string, Path>();
	private selectedHandles = new Set<string>();
	private pathAncestorTransforms = new Map<string, ElementTransform | null>();
	private selectedMeshes = new Map<string, MeshArtObject>();
	private meshAncestorTransforms = new Map<string, ElementTransform | null>();
	/** Selected cage vertices, keyed `${meshId}:${vertexIndex}`. */
	private selectedMeshVertices = new Set<string>();
	private selectedImages = new Map<string, ImageObject>();
	private imageAncestorTransforms = new Map<string, ElementTransform | null>();
	private dragState: DragState = { mode: "idle" };

	// Coordinate cache for performance
	private cachedControlPoints = new Map<string, ControlPointHandle[]>();
	private lastViewport: Viewport | null = null;
	private pointerDownTime = 0;
	private longPressTimer: ReturnType<typeof setTimeout> | null = null;
	private longPressRing: { worldX: number; worldY: number } | null = null;
	/** The frame around the selected anchors, or null without one. */
	private vertexFrame: SelectionFrame | null = null;
	/** Cursor of the vertex frame part under the hovering pointer. */
	private vertexFrameCursor: string | null = null;
	/** Corner index whose outer rotation zone is hovered while idle. */
	private hoveredRotateCorner: RotateCornerIndex | null = null;
	private hover: HoverTarget = NO_HOVER;

	public constructor(context: ToolContext) {
		this.context = context;
	}

	/** Takes the element selection as this tool's own path / mesh selection.
	 *  A selected bound text hands its (invisible) axis path over so the guide
	 *  geometry stays editable through the text. */
	public onSelectionHandedOver(): void {
		const vp = this.context.getViewport();
		if (!vp) return;

		const paths: Path[] = [];
		const meshes: MeshArtObject[] = [];
		const images: ImageObject[] = [];
		for (const id of this.context.getSelectedElementIds()) {
			const element = this.context.getElement(id);
			if (!element) continue;
			if (isPath(element)) {
				if (this.isElementEditable(element)) paths.push(element);
				continue;
			}
			if (isMesh(element)) {
				if (this.isElementEditable(element)) meshes.push(element);
				continue;
			}
			if (element.type === "image") {
				if (this.isElementEditable(element)) images.push(element);
				continue;
			}
			if (element.type !== "text" || !element.axisBinding) continue;
			const axisPath = this.context.getPathById(
				element.axisBinding.pathObjectId,
			);
			if (
				axisPath &&
				this.isElementEditable(axisPath) &&
				!paths.some((p) => p.id === axisPath.id)
			) {
				paths.push(axisPath);
			}
		}
		if (paths.length === 0 && meshes.length === 0 && images.length === 0)
			return;

		this.initWithSelectedPaths(
			paths,
			vp.viewport,
			vp.canvasWidth,
			vp.canvasHeight,
			meshes,
			images,
		);
	}

	/** Selects the given paths / meshes / images as this tool's own selection. */
	public initWithSelectedPaths(
		paths: Path[],
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
		meshes: MeshArtObject[] = [],
		images: ImageObject[] = [],
	): void {
		this.selectedPaths.clear();
		this.selectedHandles.clear();
		this.cachedControlPoints.clear();
		this.pathAncestorTransforms.clear();
		this.selectedMeshes.clear();
		this.meshAncestorTransforms.clear();
		this.selectedMeshVertices.clear();
		this.selectedImages.clear();
		this.imageAncestorTransforms.clear();
		this.cachedControlPoints.clear();

		for (const path of paths) {
			this.selectedPaths.set(path.id, path);
			this.pathAncestorTransforms.set(
				path.id,
				this.context.getAncestorTransform(path.id),
			);
		}
		for (const mesh of meshes) {
			this.selectedMeshes.set(mesh.id, mesh);
			this.meshAncestorTransforms.set(
				mesh.id,
				this.context.getAncestorTransform(mesh.id),
			);
		}
		for (const image of images) {
			this.selectedImages.set(image.id, image);
			this.imageAncestorTransforms.set(
				image.id,
				this.context.getAncestorTransform(image.id),
			);
		}

		if (paths.length > 0 || images.length > 0) {
			this.dropWholeElementFrame();
		}
		if (paths.length > 0) {
			this.context.pathSelect(paths[0].id);
		}
		if (paths.length > 0 || meshes.length > 0 || images.length > 0) {
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		}
	}

	/** Element ids holding at least one selected vertex, to hand the selection
	 *  back to SelectTool on tool switch. */
	public getVertexSelectedElementIds(): string[] {
		const ids = new Set<string>();
		for (const handleKey of this.selectedHandles) {
			ids.add(handleKey.split(":")[0]);
		}
		for (const vertexKey of this.selectedMeshVertices) {
			ids.add(vertexKey.split(":")[0]);
		}
		return [...ids];
	}

	private getHandleKey(handle: ControlPointHandle): string {
		return `${handle.pathId}:${handle.segmentIndex}:${handle.pointType}`;
	}

	public onPointerDown(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		if (this.context.isReadonly()) return;

		this.pointerDownTime = Date.now();
		this.dragStartThresholdPx = dragStartThresholdScreenPx(event.pointerType);
		this.hover = NO_HOVER;
		this.context.uiSetHoveredElement(null);

		const world = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		// Sculpting takes every drag while a path it can reshape is selected:
		// a stroke that starts on an anchor or an edge must not turn into
		// moving it. A press that never moves becomes a click on release.
		if (this.isArmedToSculpt()) {
			const session = new BrushStrokeSession({
				...this.context.getStrokeSmoothing(),
				zoom: viewport.zoom,
			});
			session.append({
				...world,
				...strokeSampleAttributes(event),
				deltaTime: 0,
			});
			this.dragState = {
				mode: "sculpt",
				session,
				startTime: event.timeStamp,
				pressEvent: event,
				hasMoved: false,
				lastCoalescedBatch: undefined,
			};
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		this.pressForEditing(event, world, viewport, canvasWidth, canvasHeight);
	}

	/**
	 * Select a clicked path with all its anchors: alone, or added to the
	 * selection and taken out of it again with shift.
	 */
	private pickPath(
		hitPath: Path,
		shiftKey: boolean,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		if (shiftKey) {
			if (this.selectedPaths.has(hitPath.id)) {
				this.deselectPath(hitPath.id);
				return;
			} else {
				this.selectedPaths.set(hitPath.id, hitPath);
				this.pathAncestorTransforms.set(
					hitPath.id,
					this.context.getAncestorTransform(hitPath.id),
				);
			}
		} else {
			this.selectedPaths.clear();
			this.pathAncestorTransforms.clear();
			this.selectedImages.clear();
			this.imageAncestorTransforms.clear();
			this.selectedPaths.set(hitPath.id, hitPath);
			this.pathAncestorTransforms.set(
				hitPath.id,
				this.context.getAncestorTransform(hitPath.id),
			);
		}

		// Select all anchor vertices of the clicked path only, so a shift+click
		// keeps the vertex selection of the other paths as it is
		if (!shiftKey) {
			this.selectedHandles.clear();
		}
		if (this.selectedPaths.has(hitPath.id)) {
			this.selectAllVerticesOf(hitPath, viewport, canvasWidth, canvasHeight);
		}

		if (this.selectedPaths.size > 0) {
			this.dropWholeElementFrame();
			this.context.pathSelect(hitPath.id);
		}
	}

	/** Take a path and its anchors out of the selection. */
	private deselectPath(pathId: string): void {
		this.selectedPaths.delete(pathId);
		this.pathAncestorTransforms.delete(pathId);
		for (const key of this.selectedHandles) {
			if (key.startsWith(`${pathId}:`)) this.selectedHandles.delete(key);
		}
		if (
			this.selectedPaths.size === 0 &&
			this.selectedMeshes.size === 0 &&
			this.selectedImages.size === 0
		) {
			this.context.selectionClear();
			// Drop the whole-element selection frame this tool may have drawn.
			this.context.uiRefreshSelectionUI(false);
		}
	}

	/**
	 * The path a click while sculpting picks: the one under the pointer, or
	 * else the smallest one whose closed outline surrounds it, filled or not.
	 */
	private sculptClickTarget(world: Point, zoom: number): Path | null {
		const hit = this.context.findPathAtPoint(
			world.x,
			world.y,
			PathEditTool.HIT_TOLERANCE_SCREEN_PX / zoom,
			true,
		);
		if (hit) return hit;

		const around = this.context
			.getAllEditablePaths()
			.filter(({ path, ancestorTransform }) => {
				if (!this.isElementEditable(path)) {
					return false;
				}
				const elementT = getTransform(path);
				const t = ancestorTransform
					? composeTransforms(ancestorTransform, elementT)
					: elementT;
				const local = inverseTransform(world.x, world.y, t);
				const closed = splitIntoSubPaths(path.segments)
					.filter((subPath) => subPath.at(-1)?.isClosed === true)
					.flat();
				return isPointInPath(local.x, local.y, { segments: closed });
			})
			.map(({ path }) => ({ path, bounds: this.context.getBounds(path.id) }));
		const area = ({ bounds }: (typeof around)[number]) =>
			bounds
				? (bounds.maxX - bounds.minX) * (bounds.maxY - bounds.minY)
				: Number.POSITIVE_INFINITY;
		return around.toSorted((a, b) => area(a) - area(b))[0]?.path ?? null;
	}

	/** A press read as editing: picking up handles, faces and paths, or starting a marquee. */
	private pressForEditing(
		event: PointerEventData,
		world: Point,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		// One overlay refresh serves every hit test this event runs — the
		// finders below read it as-is.
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);

		// Mesh cage handles take priority: they overlay the same channel but
		// their hit ids don't parse as path handles.
		const meshHit = this.findMeshHandleAtPoint(event.x, event.y);
		if (meshHit) {
			if (this.context.isElementLocked(meshHit.meshId)) return;
			const mesh = this.selectedMeshes.get(meshHit.meshId);
			if (!mesh) return;
			const draft = deepClone(mesh);
			if (meshHit.kind === "vertex") {
				const hitKey = meshVertexKey(mesh.id, meshHit.vertexIndex);
				if (event.shiftKey) {
					// Shift+click toggles membership without starting a drag.
					if (!this.selectedMeshVertices.delete(hitKey)) {
						this.selectedMeshVertices.add(hitKey);
					}
					this.dragState = { mode: "idle" };
					this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
					return;
				}
				// Clicking an unselected vertex replaces the selection; clicking one
				// that is already selected keeps the group so it can be dragged.
				if (!this.selectedMeshVertices.has(hitKey)) {
					this.selectedMeshVertices.clear();
					this.selectedMeshVertices.add(hitKey);
				}
				if (event.altKey) {
					this.dragState = {
						mode: "meshFanDrag",
						meshId: mesh.id,
						vertexIndex: meshHit.vertexIndex,
						draft,
						hasMoved: false,
						fan: beginMeshHandleFan(
							mesh.vertices,
							mesh.faces,
							meshHit.vertexIndex,
						),
					};
				} else {
					const grabLocal = this.meshWorldToLocal(mesh, world);
					this.dragState = {
						mode: "meshVertexDrag",
						meshId: mesh.id,
						vertexIndex: meshHit.vertexIndex,
						startX: grabLocal.x,
						startY: grabLocal.y,
						origins: this.selectedVertexIndicesOf(mesh.id).map((index) => ({
							index,
							x: mesh.vertices[index].x,
							y: mesh.vertices[index].y,
						})),
						draft,
						hasMoved: false,
					};
				}
			} else {
				this.dragState = {
					mode: "meshCpDrag",
					meshId: mesh.id,
					vertexIndex: meshHit.vertexIndex,
					neighborIndex: meshHit.neighborIndex,
					draft,
					hasMoved: false,
				};
			}
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		// Cutting takes the click before any selection or drag interpretation:
		// alt+shift is the shortcut, and the panel's cut mode arms a plain click.
		if (
			(this.context.pathEditGetMode() === "cut" ||
				(event.altKey && event.shiftKey)) &&
			this.tryCutAtPoint(world, viewport, canvasWidth, canvasHeight)
		) {
			return;
		}

		// The frame takes the press before unselected paths' anchors, which
		// are not drawn and would otherwise steal a visible frame handle.
		if (this.beginVertexFrameDrag(event, world, viewport)) {
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		// Try to find a handle at the clicked point
		const handle = this.findHandleAtPoint(
			event.x,
			event.y,
			world.x,
			world.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		if (handle) {
			if (this.context.isElementLocked(handle.pathId)) return;

			// If this path isn't selected yet, add it to selection
			if (!this.selectedPaths.has(handle.pathId)) {
				const newPath = this.context.getPathById(handle.pathId);
				if (newPath) {
					if (!event.shiftKey) {
						this.selectedPaths.clear();
						this.selectedHandles.clear();
						this.pathAncestorTransforms.clear();
					}
					this.selectedPaths.set(handle.pathId, newPath);
					this.pathAncestorTransforms.set(
						handle.pathId,
						this.context.getAncestorTransform(handle.pathId),
					);
				}
			}

			const handleKey = this.getHandleKey(handle);

			// Alt+click on anchor: reset CPs and enter CP creation drag mode.
			// Alt+drag on a vertex stays anchor CP editing; whole-path duplication
			// only happens on alt+drag over an edge or the face (handled below).
			if (
				event.altKey &&
				handle.type === "anchor" &&
				(handle.pointType === "start" || handle.pointType === "end")
			) {
				const path = this.selectedPaths.get(handle.pathId);
				if (path) {
					const resetPath = this.resetAnchorCPs(
						path,
						handle.segmentIndex,
						handle.pointType,
					);
					this.setEditedSegments(handle.pathId, resetPath.segments);
					this.cachedControlPoints.delete(handle.pathId);

					this.selectedHandles.clear();
					this.selectedHandles.add(handleKey);

					this.dragState = {
						mode: "controlPointDrag",
						handles: new Map([[handleKey, handle]]),
						startPositions: new Map([
							[handleKey, { x: handle.worldX, y: handle.worldY }],
						]),
						primaryHandleKey: handleKey,
						mirrorFlags: new Map(),
						mirrorSources: new Map(),
						clickedHandleKey: handleKey,
						shiftKey: event.shiftKey,
						hasMoved: false,
						startX: world.x,
						startY: world.y,
						startScreenX: event.x,
						startScreenY: event.y,
						anchorCPCreation: {
							pathId: handle.pathId,
							segmentIndex: handle.segmentIndex,
							pointType: handle.pointType,
							anchorX: handle.worldX,
							anchorY: handle.worldY,
						},
					};

					this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
					return;
				}
			}

			const canonicalKey = this.canonicalHandleKey(handleKey);
			const alreadySelected = this.selectedHandles.has(canonicalKey);

			if (event.shiftKey) {
				// Shift+click: toggle selection immediately
				if (this.selectedHandles.has(canonicalKey)) {
					this.deselectHandleWithCompanion(handleKey);
				} else {
					this.selectHandleWithCompanion(handleKey);
				}
			} else if (!alreadySelected) {
				// Unselected handle: select only this handle immediately so drag works
				this.selectedHandles.clear();
				this.selectHandleWithCompanion(handleKey);
			}
			// Selected handle without shift: keep current selection for multi-handle drag;
			// single-handle selection is confirmed in onPointerUp if no drag occurs.

			// Prepare for dragging selected handles.
			// Each corner handle type gets its own drag mode to avoid mixing.
			const clickedType = handle.type;
			const isCornerDrag =
				clickedType === "corner-radius" ||
				clickedType === "corner-superellipse-k";

			const dragHandles = new Map<string, ControlPointHandle>();
			const startPositions = new Map<string, { x: number; y: number }>();
			const startRadii = new Map<string, number>();
			const startSuperellipseKs = new Map<string, number>();
			const mirrorFlags = new Map<string, boolean>();

			for (const pathEntry of this.selectedPaths.values()) {
				const cpHandles = this.extractControlPoints(
					pathEntry,
					viewport,
					canvasWidth,
					canvasHeight,
				);

				for (const h of cpHandles) {
					const key = this.getHandleKey(h);
					if (!this.selectedHandles.has(this.canonicalHandleKey(key))) continue;
					// Corner drag: only collect handles matching the clicked type
					if (isCornerDrag && h.type !== clickedType) continue;
					// Regular drag: skip corner handles
					if (
						!isCornerDrag &&
						(h.type === "corner-radius" || h.type === "corner-superellipse-k")
					)
						continue;

					dragHandles.set(key, h);
					startPositions.set(key, { x: h.worldX, y: h.worldY });
					if (h.pointType === "corner-radius") {
						const seg = pathEntry.segments[h.segmentIndex] as PathSegment;
						startRadii.set(key, seg.cornerRadius ?? 0);
					}
					if (h.pointType === "corner-superellipse-k") {
						const seg = pathEntry.segments[h.segmentIndex] as PathSegment;
						startSuperellipseKs.set(key, seg.cornerSuperellipseN ?? 2);
					}

					// Pre-compute mirror flag for CP handles at pointerDown time
					if (h.pointType === "cp1" || h.pointType === "cp2") {
						mirrorFlags.set(key, this.shouldMirrorHandle(pathEntry, h));
					}
				}
			}

			if (isCornerDrag) {
				for (const imageEntry of this.selectedImages.values()) {
					const imgHandles = this.extractImageCornerHandles(
						imageEntry,
						viewport,
						canvasWidth,
						canvasHeight,
					);
					for (const h of imgHandles) {
						const key = this.getHandleKey(h);
						if (!this.selectedHandles.has(this.canonicalHandleKey(key)))
							continue;
						if (h.type !== clickedType) continue;
						dragHandles.set(key, h);
						startPositions.set(key, { x: h.worldX, y: h.worldY });
						if (h.pointType === "corner-radius") {
							startRadii.set(
								key,
								imageEntry.cornerRadius?.[h.segmentIndex] ?? 0,
							);
						}
						if (h.pointType === "corner-superellipse-k") {
							startSuperellipseKs.set(
								key,
								imageEntry.cornerSuperellipseN?.[h.segmentIndex] ?? 2,
							);
						}
					}
				}
			}

			const baseDragState = {
				handles: dragHandles,
				startPositions,
				primaryHandleKey: handleKey,
				clickedHandleKey: handleKey,
				shiftKey: event.shiftKey,
				hasMoved: false,
				startX: world.x,
				startY: world.y,
				startScreenX: event.x,
				startScreenY: event.y,
			} satisfies DraggingStateBase;

			if (clickedType === "corner-radius") {
				this.dragState = {
					...baseDragState,
					mode: "cornerRadiusDrag",
					startRadii,
				};
			} else if (clickedType === "corner-superellipse-k") {
				this.dragState = {
					...baseDragState,
					mode: "superellipseKDrag",
					startSuperellipseKs,
				};
			} else {
				// Snapshot original world positions of mirror-target CPs
				const mirrorSources = new Map<string, { x: number; y: number }>();
				for (const [key, flag] of mirrorFlags) {
					if (!flag) continue;
					const h = dragHandles.get(key);
					if (!h) continue;
					const pathEntry = this.selectedPaths.get(h.pathId);
					if (!pathEntry) continue;
					const ws = getWorldSegments(
						pathEntry,
						this.pathAncestorTransforms.get(h.pathId) ?? undefined,
					);
					if (h.pointType === "cp1") {
						const prevIdx =
							h.segmentIndex > 0 ? h.segmentIndex - 1 : ws.length - 1;
						const cp2 = ws[prevIdx].cp2;
						mirrorSources.set(key, { x: cp2.x, y: cp2.y });
					} else if (h.pointType === "cp2") {
						const nextIdx =
							h.segmentIndex < ws.length - 1 ? h.segmentIndex + 1 : 0;
						const cp1 = ws[nextIdx].cp1;
						mirrorSources.set(key, { x: cp1.x, y: cp1.y });
					}
				}

				this.dragState = {
					...baseDragState,
					mode: "controlPointDrag",
					mirrorFlags,
					mirrorSources,
					cpAnchor: this.getCPAnchorWorld(handle),
				};

				// Long-press feedback for anchors (delete / CP creation) and CPs (mirror break)
				if (
					handle.pointType === "start" ||
					handle.pointType === "end" ||
					handle.pointType === "cp1" ||
					handle.pointType === "cp2"
				) {
					this.startLongPressTimer(
						handle.worldX,
						handle.worldY,
						viewport,
						canvasWidth,
						canvasHeight,
					);
				}
			}

			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		// No handle clicked - a selected path's curve under the cursor bends
		// on drag, and its face moves the whole path.
		if (this.selectedPaths.size > 0) {
			const site = this.findCurveSiteAt(
				world,
				viewport,
				this.context
					.getAllEditablePaths()
					.filter(({ path }) => this.selectedPaths.has(path.id)),
			);
			if (site?.position.kind === "edge") {
				this.dragState = {
					mode: "segmentBendDrag",
					pathId: site.path.id,
					segmentIndex: site.segmentIndex,
					t: site.position.t,
					originalSegments: site.path.segments,
					startX: world.x,
					startY: world.y,
					startScreenX: event.x,
					startScreenY: event.y,
					hasMoved: false,
				};
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
				return;
			}

			const hitPath = this.pickTargetAt(world, viewport)?.path;
			if (hitPath && this.selectedPaths.has(hitPath.id)) {
				// Clicked on the face of an already-selected path → pending before drag
				this.dragState = {
					mode: "faceDragPending",
					pathId: hitPath.id,
					startX: world.x,
					startY: world.y,
					shiftKey: event.shiftKey,
					altKey: event.altKey,
				};
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
				return;
			}
		}

		// No handle and no face drag - try to select a path
		const target = this.pickTargetAt(world, viewport);
		const hitPath = target?.path;

		if (hitPath) {
			this.pickPath(
				hitPath,
				event.shiftKey,
				viewport,
				canvasWidth,
				canvasHeight,
			);

			// Enter face drag mode so the user can immediately drag the object
			this.dragState = {
				mode: "faceDrag",
				startX: world.x,
				startY: world.y,
				appliedDeltaX: 0,
				appliedDeltaY: 0,
				hasMoved: false,
				altKey: event.altKey,
				hasDuplicated: false,
			};

			// Update UI to show control points
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		} else if (
			target?.element &&
			this.selectWholeElement(
				target.element,
				world,
				viewport,
				canvasWidth,
				canvasHeight,
			)
		) {
			// A non-path element (image, mesh container, …) was picked up.
			return;
		} else {
			// Empty space: start marquee/lasso selection
			if (!event.shiftKey) {
				this.selectedHandles.clear();
				this.selectedPaths.clear();
				this.pathAncestorTransforms.clear();
			}
			const selMode = this.context.pathEditGetSelectionMode();
			if (selMode === "lasso") {
				this.dragState = {
					mode: "pending-lasso",
					startX: world.x,
					startY: world.y,
					shiftKey: event.shiftKey,
				};
			} else {
				this.dragState = {
					mode: "marquee",
					startX: world.x,
					startY: world.y,
					shiftKey: event.shiftKey,
				};
			}
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		}
	}

	public onPointerMove(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const ds = this.dragState;
		const world = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		if (ds.mode === "idle") {
			this.vertexFrameCursor = this.vertexFrameCursorAt(event, world, viewport);
			const nextRotateCorner = this.vertexFrameRotateCornerAt(world, viewport);
			const rotateCornerChanged = nextRotateCorner !== this.hoveredRotateCorner;
			this.hoveredRotateCorner = nextRotateCorner;
			const hoverChanged = this.updateHover(
				event,
				world,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			if (rotateCornerChanged && !hoverChanged) {
				this.refreshVertexFrameOverlay(viewport.zoom);
			}
			return;
		}

		if (ds.mode === "vertexFrameResize") {
			ds.hasMoved = true;
			ds.bounds = calculateResizedBounds(
				ds.frame.bounds,
				ds.handle,
				world.x,
				world.y,
				ds.startX,
				ds.startY,
				{
					constrainAspect: event.shiftKey,
					anchorCenter: event.altKey,
					allowFlip: true,
				},
			);
			// The anchors follow the box inside the padding, so the frame drawn
			// around them after release lands where the dragged one was.
			this.previewVertexFrameMap(
				ds.targets,
				createResizeAffine(
					insetBounds(ds.frame.bounds, ds.padding),
					insetBounds(ds.bounds, ds.padding),
					{ x: ds.bounds.flipX, y: ds.bounds.flipY },
				),
			);
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "vertexFrameRotate") {
			ds.hasMoved = true;
			ds.angle = rotationDragAngle(
				ds.center,
				ds.startAngle,
				world.x,
				world.y,
				event.shiftKey,
			);
			this.previewVertexFrameMap(
				ds.targets,
				elementTransformToAffine(rotationAbout(ds.center, ds.angle)),
			);
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "meshVertexDrag" || ds.mode === "meshCpDrag") {
			this.handleMeshDragMove(ds, world, viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "meshFanDrag") {
			this.handleMeshFanMove(ds, world, viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "elementDrag") {
			const [dx, dy] = constrainDragDelta(
				world.x - ds.startX,
				world.y - ds.startY,
				event.shiftKey,
			);
			if (
				!ds.hasMoved &&
				Math.hypot(dx, dy) * viewport.zoom <= this.dragStartThresholdPx
			)
				return;
			ds.hasMoved = true;
			const d = ds.ancestorT
				? inverseTransformVector(dx, dy, ds.ancestorT)
				: { x: dx, y: dy };
			const nextTransform = {
				...ds.originTransform,
				x: ds.originTransform.x + d.x,
				y: ds.originTransform.y + d.y,
			};
			// Yjs-free preview; the single commit happens on release.
			this.context.previewDeformation([
				{
					elementId: ds.elementId,
					layerId: ds.layerId,
					updates: { transform: nextTransform },
				},
			]);
			const draggedImage = this.selectedImages.get(ds.elementId);
			if (draggedImage) {
				this.selectedImages.set(ds.elementId, {
					...draggedImage,
					transform: nextTransform,
				});
				this.cachedControlPoints.delete(ds.elementId);
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			}
			return;
		}

		if (ds.mode === "marquee") {
			this.updateMarqueeOverlay({
				startX: ds.startX,
				startY: ds.startY,
				endX: world.x,
				endY: world.y,
			});
			return;
		}

		if (ds.mode === "pending-lasso") {
			const worldDist = Math.hypot(world.x - ds.startX, world.y - ds.startY);
			if (worldDist * viewport.zoom > 3) {
				this.dragState = {
					mode: "lasso",
					shiftKey: ds.shiftKey,
					path: [
						{ x: ds.startX, y: ds.startY },
						{ x: world.x, y: world.y },
					],
				};
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			}
			return;
		}

		if (ds.mode === "lasso") {
			ds.path.push({ x: world.x, y: world.y });
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "sculpt") {
			const samples = event.coalesced?.length ? event.coalesced : null;
			if (samples && areCoalescedBatchesEqual(ds.lastCoalescedBatch, samples)) {
				return;
			}
			ds.lastCoalescedBatch = samples ?? undefined;
			ds.hasMoved ||=
				Math.hypot(event.x - ds.pressEvent.x, event.y - ds.pressEvent.y) >
				this.dragStartThresholdPx;
			for (const sample of samples ?? [event]) {
				ds.session.append({
					...screenToWorld(
						sample.x,
						sample.y,
						viewport,
						canvasWidth,
						canvasHeight,
					),
					...strokeSampleAttributes(sample),
					deltaTime: Math.max(sample.timeStamp - ds.startTime, 0),
				});
			}
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "segmentBendDrag") {
			if (
				!ds.hasMoved &&
				Math.hypot(event.x - ds.startScreenX, event.y - ds.startScreenY) <=
					this.dragStartThresholdPx
			)
				return;
			ds.hasMoved = true;

			const path = this.selectedPaths.get(ds.pathId);
			if (!path) return;

			// cp1/cp2 live in the path's local space, so the pointer offset must
			// be pulled through the inverse of the composed linear transform.
			const ancestorT = this.pathAncestorTransforms.get(ds.pathId) ?? null;
			const t = getTransform(path);
			const delta = inverseTransformVector(
				world.x - ds.startX,
				world.y - ds.startY,
				ancestorT ? composeTransforms(ancestorT, t) : t,
			);
			const newSegments = bendSegmentAtT(
				ds.originalSegments,
				ds.segmentIndex,
				ds.t,
				delta.x,
				delta.y,
			);
			this.setEditedSegments(ds.pathId, newSegments);
			this.context.previewSegments?.(ds.pathId, newSegments);
			this.cachedControlPoints.delete(ds.pathId);
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		// Promote faceDragPending → faceDrag on threshold
		if (ds.mode === "faceDragPending") {
			const dx = world.x - ds.startX;
			const dy = world.y - ds.startY;
			if (Math.hypot(dx, dy) * viewport.zoom <= this.dragStartThresholdPx)
				return;
			this.dragState = {
				mode: "faceDrag",
				startX: ds.startX,
				startY: ds.startY,
				appliedDeltaX: 0,
				appliedDeltaY: 0,
				hasMoved: false,
				altKey: ds.altKey,
				hasDuplicated: false,
			};
		}

		// Face drag mode: move all segments of selected paths by delta
		if (this.dragState.mode === "faceDrag") {
			const ds = this.dragState;
			if (
				!ds.hasMoved &&
				Math.hypot(world.x - ds.startX, world.y - ds.startY) * viewport.zoom <=
					this.dragStartThresholdPx
			)
				return;

			// Alt+drag: duplicate the whole path on the first move, then drag the
			// copies (originals stay put). Mirrors SelectTool's alt-drag duplicate.
			if (ds.altKey && !ds.hasDuplicated) {
				ds.hasDuplicated = true;
				if (!this.context.isReadonly() && this.selectedPaths.size > 0) {
					this.duplicateSelectedPathsForAltDrag(
						viewport,
						canvasWidth,
						canvasHeight,
					);
				}
			}

			ds.hasMoved = true;

			// Paths are shifted incrementally, so apply only the part of the
			// (possibly Shift-constrained) total delta not applied yet.
			const [deltaX, deltaY] = constrainDragDelta(
				world.x - ds.startX,
				world.y - ds.startY,
				event.shiftKey,
			);
			const stepX = deltaX - ds.appliedDeltaX;
			const stepY = deltaY - ds.appliedDeltaY;

			for (const [pathId, path] of this.selectedPaths) {
				// setEditedSegments holds the pivot where it was, so a local shift
				// moves the drawn shape through the placement's linear part; undo
				// it to follow the pointer.
				const ancestorT = this.pathAncestorTransforms.get(pathId) ?? null;
				const t = getTransform(path);
				const { x: localDeltaX, y: localDeltaY } = inverseTransformVector(
					stepX,
					stepY,
					ancestorT ? composeTransforms(ancestorT, t) : t,
				);

				const newSegments = path.segments.map((seg) => ({
					...seg,
					start: seg.start
						? {
								...seg.start,
								x: seg.start.x + localDeltaX,
								y: seg.start.y + localDeltaY,
							}
						: undefined,
					cp1: seg.cp1,
					cp2: seg.cp2,
					end: {
						...seg.end,
						x: seg.end.x + localDeltaX,
						y: seg.end.y + localDeltaY,
					},
				}));

				this.setEditedSegments(pathId, newSegments);
				this.cachedControlPoints.delete(pathId);
			}

			ds.appliedDeltaX = deltaX;
			ds.appliedDeltaY = deltaY;
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		// Handle drag modes (controlPointDrag, cornerRadiusDrag, superellipseKDrag)
		if (
			ds.mode !== "controlPointDrag" &&
			ds.mode !== "cornerRadiusDrag" &&
			ds.mode !== "superellipseKDrag"
		)
			return;

		if (!ds.hasMoved) {
			const screenDx = event.x - ds.startScreenX;
			const screenDy = event.y - ds.startScreenY;
			if (Math.hypot(screenDx, screenDy) <= this.dragStartThresholdPx) return;
			ds.hasMoved = true;
			this.cancelLongPressTimer();

			if (ds.mode === "controlPointDrag") {
				const elapsed = Date.now() - this.pointerDownTime;
				const handle = ds.handles.get(ds.clickedHandleKey);
				const isLongPress = elapsed >= LONG_PRESS_MS;

				// Long-press + drag on one CP of a symmetric pair frees it from the
				// mirror, so that handle can be shaped on its own.
				if (
					isLongPress &&
					(handle?.pointType === "cp1" || handle?.pointType === "cp2")
				) {
					ds.mirrorFlags.set(ds.clickedHandleKey, false);
				}

				// Long-press + drag → Alt+drag equivalent (reset CPs and enter CP creation)
				if (
					isLongPress &&
					!ds.anchorCPCreation &&
					handle?.type === "anchor" &&
					(handle.pointType === "start" || handle.pointType === "end")
				) {
					const path = this.selectedPaths.get(handle.pathId);
					if (path) {
						const resetPath = this.resetAnchorCPs(
							path,
							handle.segmentIndex,
							handle.pointType,
						);
						this.setEditedSegments(handle.pathId, resetPath.segments);
						this.cachedControlPoints.delete(handle.pathId);
						ds.anchorCPCreation = {
							pathId: handle.pathId,
							segmentIndex: handle.segmentIndex,
							pointType: handle.pointType,
							anchorX: handle.worldX,
							anchorY: handle.worldY,
						};
					}
				}
			}
		}

		// Alt+anchor drag: create tangent CPs by dragging from anchor
		if (ds.mode === "controlPointDrag" && ds.anchorCPCreation) {
			const { pathId, segmentIndex, pointType, anchorX, anchorY } =
				ds.anchorCPCreation;
			const path = this.selectedPaths.get(pathId);
			if (!path) return;

			const [dx, dy] = constrainDragDelta(
				world.x - anchorX,
				world.y - anchorY,
				event.shiftKey,
			);

			// cp1/cp2 live in the path's local space, so the pointer offset must
			// be pulled through the inverse of the composed linear transform.
			const ancestorT = this.pathAncestorTransforms.get(pathId) ?? null;
			const t = getTransform(path);
			const delta = inverseTransformVector(
				dx,
				dy,
				ancestorT ? composeTransforms(ancestorT, t) : t,
			);
			const newSegments = applyAnchorCPDrag(
				path.segments,
				segmentIndex,
				pointType,
				delta.x,
				delta.y,
			);

			this.setEditedSegments(pathId, newSegments);
			this.cachedControlPoints.delete(pathId);
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		// Delta from the pointer's down position (not handle center)
		// to avoid snapping the handle to the pointer on first move
		const [deltaX, deltaY] =
			ds.mode === "controlPointDrag" && event.shiftKey
				? this.constrainHandleDelta(
						ds,
						world.x - ds.startX,
						world.y - ds.startY,
					)
				: [world.x - ds.startX, world.y - ds.startY];

		// Corner handles on every selected path follow the clicked handle's delta,
		// so it is measured once against that handle's own corner.
		let applyCornerDelta:
			| ((path: Path, handles: ControlPointHandle[]) => PathSegment[])
			| null = null;
		if (ds.mode === "cornerRadiusDrag") {
			const delta = this.computeCornerRadiusDelta(
				ds,
				event.x,
				event.y,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			if (delta === null) return;
			applyCornerDelta = (path, handles) =>
				this.handleCornerRadiusDrag(ds, path, handles, delta);
		} else if (ds.mode === "superellipseKDrag") {
			const delta = this.computeSuperellipseKDelta(
				ds,
				world.x,
				world.y,
				viewport.zoom,
			);
			if (delta === null) return;
			applyCornerDelta = (path, handles) =>
				this.handleSuperellipseKDrag(ds, path, handles, delta);
		}

		// Update all selected paths
		for (const [pathId, path] of this.selectedPaths) {
			const handlesForThisPath = Array.from(ds.handles.values()).filter(
				(h) => h.pathId === pathId,
			);

			if (handlesForThisPath.length === 0) continue;

			let newSegments = [...path.segments];

			if (applyCornerDelta) {
				newSegments = applyCornerDelta(
					{ ...path, segments: newSegments as PathSegment[] },
					handlesForThisPath,
				) as CubicBezierSegment[];
			} else if (ds.mode === "controlPointDrag") {
				for (const handle of handlesForThisPath) {
					const startPos = ds.startPositions.get(this.getHandleKey(handle));
					if (!startPos) continue;

					const newX = startPos.x + deltaX;
					const newY = startPos.y + deltaY;

					newSegments = this.updateControlPoint(
						ds,
						newSegments,
						handle,
						newX,
						newY,
						event.altKey,
					);
				}
			}

			// Update temporary path for preview
			this.setEditedSegments(pathId, newSegments);

			// Real-time preview for all drag modes
			if (this.context.previewSegments) {
				this.context.previewSegments(pathId, newSegments);
			}

			// Invalidate cache for this path since segments changed
			this.cachedControlPoints.delete(pathId);
		}

		// Update all selected images on corner drag
		if (applyCornerDelta && this.selectedImages.size > 0) {
			const layerId = this.context.getCurrentLayerId();
			const previews: Array<{
				elementId: string;
				layerId: string;
				updates: Partial<AnyArtObject>;
			}> = [];
			for (const [imageId, image] of this.selectedImages) {
				const handlesForThisImage = Array.from(ds.handles.values()).filter(
					(h) => h.pathId === imageId,
				);
				if (handlesForThisImage.length === 0) continue;

				const updatedSegs = applyCornerDelta(
					imageToCornerPath(image),
					handlesForThisImage,
				);
				const updates = extractImageCornerValues(updatedSegs);
				this.selectedImages.set(imageId, { ...image, ...updates });
				this.cachedControlPoints.delete(imageId);
				if (layerId) {
					previews.push({ elementId: imageId, layerId, updates });
				}
			}
			if (previews.length > 0) {
				this.context.previewDeformation(previews);
			}
		}

		// Update UI
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
	}

	public onPointerUp(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		this.clearLongPressRing();
		const ds = this.dragState;

		if (ds.mode === "vertexFrameResize" || ds.mode === "vertexFrameRotate") {
			if (ds.hasMoved) {
				const pathsToCommit = ds.targets.flatMap(
					({ pathId }): Array<[string, CubicBezierSegment[]]> => {
						const path = this.selectedPaths.get(pathId);
						return path ? [[pathId, path.segments]] : [];
					},
				);
				this.context.batchPathUpdate(pathsToCommit);
				for (const [pathId] of pathsToCommit) this.reloadPath(pathId);
			}
			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "elementDrag") {
			if (ds.hasMoved) {
				const world = screenToWorld(
					event.x,
					event.y,
					viewport,
					canvasWidth,
					canvasHeight,
				);
				this.context.clearDeformationPreview([ds.elementId]);
				// elementsMove knows the per-type move semantics (path segments,
				// blends, path-bound text, …) and commits once.
				this.context.elementsMove(
					[ds.elementId],
					...constrainDragDelta(
						world.x - ds.startX,
						world.y - ds.startY,
						event.shiftKey,
					),
				);
				if (this.selectedImages.has(ds.elementId)) {
					const latest = this.context.getElement(ds.elementId);
					if (latest && latest.type === "image") {
						this.selectedImages.set(ds.elementId, latest);
						this.cachedControlPoints.delete(ds.elementId);
					}
				}
			} else {
				this.context.clearDeformationPreview?.([ds.elementId]);
			}
			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (
			ds.mode === "meshVertexDrag" ||
			ds.mode === "meshCpDrag" ||
			ds.mode === "meshFanDrag"
		) {
			if (ds.hasMoved) {
				const layerId = this.context.getCurrentLayerId();
				if (layerId) {
					// Single commit per drag — the preview override was Yjs-free, so
					// this is the whole undo unit.
					this.context.applyDeformation([
						{
							elementId: ds.meshId,
							layerId,
							updates: { vertices: ds.draft.vertices, faces: ds.draft.faces },
						},
					]);
					this.selectedMeshes.set(ds.meshId, ds.draft);
				}
			} else {
				this.context.clearDeformationPreview([ds.meshId]);
			}
			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "marquee") {
			this.updateMarqueeOverlay(null);

			const world = screenToWorld(
				event.x,
				event.y,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			const minX = Math.min(ds.startX, world.x);
			const maxX = Math.max(ds.startX, world.x);
			const minY = Math.min(ds.startY, world.y);
			const maxY = Math.max(ds.startY, world.y);

			if (!ds.shiftKey) {
				this.selectedHandles.clear();
				this.selectedMeshVertices.clear();
			}

			// Search all editable paths (all layers including groups)
			for (const {
				path,
				ancestorTransform,
			} of this.context.getAllEditablePaths()) {
				if (!this.isElementEditable(path)) continue;
				const worldSegs = getWorldSegments(
					path,
					ancestorTransform ?? undefined,
				);
				const isClosedPath = path.segments.at(-1)?.isClosed === true;
				for (let i = 0; i < path.segments.length; i++) {
					const seg = path.segments[i];
					const ws = worldSegs[i];
					// Start anchor
					if (i === 0 && seg.start && !isClosedPath && ws.start) {
						const { x, y } = ws.start;
						if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
							if (!this.selectedPaths.has(path.id)) {
								this.selectedPaths.set(path.id, path);
								this.pathAncestorTransforms.set(path.id, ancestorTransform);
							}
							this.selectedHandles.add(`${path.id}:${i}:start`);
						}
					}
					// End anchor + corner-radius
					{
						const { x, y } = ws.end;
						if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
							if (!this.selectedPaths.has(path.id)) {
								this.selectedPaths.set(path.id, path);
								this.pathAncestorTransforms.set(path.id, ancestorTransform);
							}
							this.selectedHandles.add(`${path.id}:${i}:end`);
							this.selectedHandles.add(`${path.id}:${i}:corner-radius`);
						}
					}
				}
			}

			this.selectMeshVerticesWhere(
				({ x, y }) => x >= minX && x <= maxX && y >= minY && y <= maxY,
			);
			this.selectImageCornersWhere(
				({ x, y }) => x >= minX && x <= maxX && y >= minY && y <= maxY,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			if (!ds.shiftKey) {
				this.pruneUnselectedImages();
			}

			if (
				this.selectedPaths.size === 0 &&
				this.selectedMeshes.size === 0 &&
				this.selectedImages.size === 0
			) {
				this.context.selectionClear();
				// Drop the whole-element selection frame this tool may have drawn.
				this.context.uiRefreshSelectionUI(false);
			}

			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "pending-lasso") {
			if (!ds.shiftKey) {
				this.pruneUnselectedImages();
			}
			if (
				this.selectedPaths.size === 0 &&
				this.selectedMeshes.size === 0 &&
				this.selectedImages.size === 0
			) {
				this.context.selectionClear();
				this.context.uiRefreshSelectionUI(false);
			}
			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "lasso") {
			const polygon = ds.path;

			if (!ds.shiftKey) {
				this.selectedHandles.clear();
				this.selectedMeshVertices.clear();
			}

			// Search all editable paths (all layers including groups)
			for (const {
				path,
				ancestorTransform,
			} of this.context.getAllEditablePaths()) {
				if (!this.isElementEditable(path)) continue;
				const worldSegs = getWorldSegments(
					path,
					ancestorTransform ?? undefined,
				);
				const isClosedPath = path.segments.at(-1)?.isClosed === true;
				for (let i = 0; i < path.segments.length; i++) {
					const seg = path.segments[i];
					const ws = worldSegs[i];
					// Start anchor
					if (i === 0 && seg.start && !isClosedPath && ws.start) {
						const { x, y } = ws.start;
						if (pointInPolygon(x, y, polygon)) {
							if (!this.selectedPaths.has(path.id)) {
								this.selectedPaths.set(path.id, path);
								this.pathAncestorTransforms.set(path.id, ancestorTransform);
							}
							this.selectedHandles.add(`${path.id}:${i}:start`);
						}
					}
					// End anchor + corner-radius
					{
						const { x, y } = ws.end;
						if (pointInPolygon(x, y, polygon)) {
							if (!this.selectedPaths.has(path.id)) {
								this.selectedPaths.set(path.id, path);
								this.pathAncestorTransforms.set(path.id, ancestorTransform);
							}
							this.selectedHandles.add(`${path.id}:${i}:end`);
							this.selectedHandles.add(`${path.id}:${i}:corner-radius`);
						}
					}
				}
			}

			this.selectMeshVerticesWhere(({ x, y }) => pointInPolygon(x, y, polygon));
			this.selectImageCornersWhere(
				({ x, y }) => pointInPolygon(x, y, polygon),
				viewport,
				canvasWidth,
				canvasHeight,
			);
			if (!ds.shiftKey) {
				this.pruneUnselectedImages();
			}

			if (
				this.selectedPaths.size === 0 &&
				this.selectedMeshes.size === 0 &&
				this.selectedImages.size === 0
			) {
				this.context.selectionClear();
				// Drop the whole-element selection frame this tool may have drawn.
				this.context.uiRefreshSelectionUI(false);
			}

			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "sculpt" && !ds.hasMoved) {
			// A click only selects: there is no anchor or curve to edit while
			// sculpting, and an unfilled outline is picked from inside it too.
			ds.session.abort();
			this.dragState = { mode: "idle" };
			const { pressEvent } = ds;
			const world = screenToWorld(
				pressEvent.x,
				pressEvent.y,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			const target = this.sculptClickTarget(world, viewport.zoom);
			if (target) {
				this.pickPath(
					target,
					pressEvent.shiftKey,
					viewport,
					canvasWidth,
					canvasHeight,
				);
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
				return;
			}
			// Elsewhere it picks up what the path edit tool would, or clears.
			this.pressForEditing(
				pressEvent,
				world,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			this.onPointerUp(event, viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "sculpt") {
			this.dragState = { mode: "idle" };
			// The preview fit is what the user saw, so it is what reshapes.
			const stroke = ds.session.getCommitSegments();
			ds.session.commit();
			if (stroke.length > 0) this.sculptSelectedPaths(stroke, viewport);
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "segmentBendDrag") {
			if (ds.hasMoved) {
				const path = this.selectedPaths.get(ds.pathId);
				if (path) {
					this.context.batchPathUpdate([[ds.pathId, path.segments]]);
					this.reloadPath(ds.pathId);
				}
			}
			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "faceDragPending") {
			// Released before threshold: a click on the fill selects that path
			// alone, and a shift+click takes it out of the selection
			const path = this.selectedPaths.get(ds.pathId);
			if (ds.shiftKey) {
				this.deselectPath(ds.pathId);
			} else if (path) {
				const ancestorTransform = this.pathAncestorTransforms.get(path.id);
				this.selectedPaths.clear();
				this.pathAncestorTransforms.clear();
				this.selectedHandles.clear();
				this.selectedPaths.set(path.id, path);
				this.pathAncestorTransforms.set(path.id, ancestorTransform ?? null);
				this.selectAllVerticesOf(path, viewport, canvasWidth, canvasHeight);
			}
			this.dragState = { mode: "idle" };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return;
		}

		if (ds.mode === "faceDrag") {
			if (!ds.hasMoved) {
				// Click without drag: onPointerDown already selected the clicked path's vertices
				this.dragState = { mode: "idle" };
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
				return;
			}

			// Finalize face drag: commit segment updates atomically
			{
				const pathsToCommit: Array<[string, CubicBezierSegment[]]> = [];
				for (const [pathId, path] of this.selectedPaths) {
					pathsToCommit.push([pathId, path.segments]);
				}
				this.context.batchPathUpdate(pathsToCommit);
				for (const [pathId] of pathsToCommit) this.reloadPath(pathId);
			}

			this.dragState = { mode: "idle" };

			if (this.selectedPaths.size > 0) {
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			}
			return;
		}

		if (
			ds.mode === "controlPointDrag" ||
			ds.mode === "cornerRadiusDrag" ||
			ds.mode === "superellipseKDrag"
		) {
			if (!ds.hasMoved) {
				// Long-press without drag: delete the anchor (only for anchor handles, not CPs)
				if (ds.mode === "controlPointDrag") {
					const pointType = ds.clickedHandleKey.split(":")[2];
					if (pointType === "start" || pointType === "end") {
						const elapsed = Date.now() - this.pointerDownTime;
						if (elapsed >= LONG_PRESS_MS) {
							this.deleteSingleAnchor(ds.clickedHandleKey);
							this.dragState = { mode: "idle" };
							this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
							return;
						}
					}
				}

				// Click without drag: confirm single-handle selection
				if (!ds.shiftKey) {
					this.selectedHandles.clear();
					this.selectHandleWithCompanion(ds.clickedHandleKey);
				}
				// Shift+click: toggle was already applied in onPointerDown
			} else {
				// Finalize changes for all dragged paths and images atomically
				{
					const pathsToCommit: Array<[string, CubicBezierSegment[]]> = [];
					for (const [pathId, path] of this.selectedPaths) {
						const hadDraggedHandles = Array.from(ds.handles.values()).some(
							(h) => h.pathId === pathId,
						);

						if (hadDraggedHandles) {
							pathsToCommit.push([pathId, path.segments]);
						}
					}
					if (pathsToCommit.length > 0) {
						this.context.batchPathUpdate(pathsToCommit);
						for (const [pathId] of pathsToCommit) this.reloadPath(pathId);
					}

					const layerId = this.context.getCurrentLayerId();
					const imageCommits: Array<{
						elementId: string;
						layerId: string;
						updates: Partial<AnyArtObject>;
					}> = [];
					if (layerId) {
						for (const [imageId, image] of this.selectedImages) {
							const hadDraggedHandles = Array.from(ds.handles.values()).some(
								(h) => h.pathId === imageId,
							);
							if (hadDraggedHandles) {
								imageCommits.push({
									elementId: imageId,
									layerId,
									updates: {
										cornerRadius: image.cornerRadius,
										cornerSuperellipseN: image.cornerSuperellipseN,
									},
								});
							}
						}
					}
					if (imageCommits.length > 0) {
						this.context.applyDeformation(imageCommits);
						for (const commit of imageCommits) {
							const latest = this.context.getElement(commit.elementId);
							if (latest && latest.type === "image") {
								this.selectedImages.set(commit.elementId, latest);
							}
							this.cachedControlPoints.delete(commit.elementId);
						}
					}
				}
			}
		}

		this.dragState = { mode: "idle" };

		// Update UI
		if (this.selectedPaths.size > 0 || this.selectedImages.size > 0) {
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		}
	}

	public onDoubleClick(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		// No anchor is added or cut while sculpting.
		if (this.isArmedToSculpt()) return;
		const world = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		// One overlay refresh serves every hit test this event runs — the
		// finders below read it as-is.
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);

		// Double-click on a cage vertex: promote a derived vertex to explicit.
		// A vertex hit always wins over the face beneath it, so a double-click
		// on any cage vertex never subdivides the face.
		const meshHit = this.findMeshHandleAtPoint(event.x, event.y);
		if (meshHit?.kind === "vertex") {
			this.promoteMeshVertexToExplicit(
				meshHit.meshId,
				meshHit.vertexIndex,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			return;
		}

		// Double-click near a cage edge: insert a vertex on that edge.
		if (this.splitMeshEdgeAt(world, viewport, canvasWidth, canvasHeight)) {
			return;
		}

		// Double-click inside a selected mesh cage face: subdivide it there.
		if (this.subdivideMeshFaceAt(world, viewport, canvasWidth, canvasHeight)) {
			return;
		}

		const handle = this.findHandleAtPoint(
			event.x,
			event.y,
			world.x,
			world.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		// Nothing under the cursor but the curve itself: give it a new anchor.
		if (!handle) {
			this.tryInsertAnchorAt(world, viewport, canvasWidth, canvasHeight);
			return;
		}

		// Only reset CPs for anchor handles (start/end)
		if (handle.type !== "anchor") return;

		const path = this.selectedPaths.get(handle.pathId);
		if (!path) return;

		const newSegments = path.segments.map((seg) => ({
			...seg,
			start: seg.start ? { ...seg.start } : undefined,
			cp1: { ...seg.cp1 },
			cp2: { ...seg.cp2 },
			end: { ...seg.end },
		}));
		const lastSeg = newSegments[newSegments.length - 1];
		const isClosedPath = lastSeg?.isClosed === true;

		if (handle.pointType === "end") {
			const seg = newSegments[handle.segmentIndex];
			// Reset cp2 to zero offset (relative to end anchor)
			seg.cp2 = { x: 0, y: 0 };
			// Reset cp1 of next segment to zero offset (relative to start anchor)
			const nextSeg =
				handle.segmentIndex < newSegments.length - 1
					? newSegments[handle.segmentIndex + 1]
					: isClosedPath
						? newSegments[0]
						: null;
			if (nextSeg) {
				nextSeg.cp1 = { x: 0, y: 0 };
			}
		} else if (handle.pointType === "start") {
			const seg = newSegments[handle.segmentIndex];
			if (seg.start) {
				// Reset cp1 to zero offset (relative to start anchor)
				seg.cp1 = { x: 0, y: 0 };
				// Reset cp2 of previous segment to zero offset (relative to end anchor)
				const prevSeg = isClosedPath
					? newSegments[newSegments.length - 1]
					: null;
				if (prevSeg) {
					prevSeg.cp2 = { x: 0, y: 0 };
				}
			}
		}

		this.context.pathUpdate(handle.pathId, newSegments);
		this.reloadPath(handle.pathId);
		this.cachedControlPoints.delete(handle.pathId);
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
	}

	public onPointerLeave(): void {
		this.context.uiSetHoveredElement(null);
		this.vertexFrameCursor = null;
		const hadRotateCorner = this.hoveredRotateCorner !== null;
		this.hoveredRotateCorner = null;
		const hadHover = this.hover !== NO_HOVER;
		this.hover = NO_HOVER;
		const vp = this.context.getViewport();
		if (!vp) return;
		if (hadHover) {
			this.updatePathEditUI(vp.viewport, vp.canvasWidth, vp.canvasHeight);
		} else if (hadRotateCorner) {
			this.refreshVertexFrameOverlay(vp.viewport.zoom);
		}
	}

	public onCancel(): void {
		this.clearLongPressRing();
		if (this.dragState.mode === "elementDrag") {
			this.context.clearDeformationPreview?.([this.dragState.elementId]);
		}
		this.dragState = { mode: "idle" };
		this.vertexFrameCursor = null;
		this.hoveredRotateCorner = null;
		this.hover = NO_HOVER;
		this.context.uiSetHoveredElement(null);
		this.onDeselectAll();
		// Sculpting goes on after a cancelled drag, such as one a second
		// finger interrupts to pan or zoom.
		if (this.context.pathEditGetMode() === "cut") {
			this.context.pathEditSetMode("edit");
		}
	}

	public onDeselectAll(): void {
		const previewIds = [
			...this.selectedMeshes.keys(),
			...this.selectedPaths.keys(),
			...this.selectedImages.keys(),
		];
		if (previewIds.length > 0) {
			this.context.clearDeformationPreview?.(previewIds);
		}
		this.selectedMeshes.clear();
		this.meshAncestorTransforms.clear();
		this.selectedMeshVertices.clear();
		this.selectedImages.clear();
		this.imageAncestorTransforms.clear();
		this.cachedControlPoints.clear();
		this.clearSelection();
		this.context.pathEditUpdateSelectedAnchors([]);
	}

	public saveInterruptibleState(): unknown {
		return {
			selectedPaths: new Map(this.selectedPaths),
			selectedHandles: new Set(this.selectedHandles),
			pathAncestorTransforms: new Map(this.pathAncestorTransforms),
			selectedImages: new Map(this.selectedImages),
			imageAncestorTransforms: new Map(this.imageAncestorTransforms),
		};
	}

	public restoreFromInterrupt(state: unknown): void {
		const s = state as {
			selectedPaths: typeof this.selectedPaths;
			selectedHandles: typeof this.selectedHandles;
			pathAncestorTransforms: typeof this.pathAncestorTransforms;
			selectedImages: typeof this.selectedImages;
			imageAncestorTransforms: typeof this.imageAncestorTransforms;
		};
		this.selectedPaths = s.selectedPaths;
		this.selectedHandles = s.selectedHandles;
		this.pathAncestorTransforms = s.pathAncestorTransforms;
		this.selectedImages = s.selectedImages;
		this.imageAncestorTransforms = s.imageAncestorTransforms;
	}

	public getCursor(): string {
		const ds = this.dragState;
		if (
			ds.mode === "lasso" ||
			ds.mode === "pending-lasso" ||
			ds.mode === "sculpt"
		) {
			return "crosshair";
		}
		if (ds.mode === "vertexFrameResize") {
			return getResizeCursor(
				ds.handle,
				ds.frame.matrix,
				this.lastViewport?.rotation ?? 0,
			);
		}
		if (ds.mode !== "idle") {
			return "grabbing";
		}
		// Armed to cut or sculpt: never offer the grab cursor, the press won't
		// move anything.
		if (this.context.pathEditGetMode() === "cut" || this.isArmedToSculpt()) {
			return "crosshair";
		}
		if (this.vertexFrameCursor) {
			return this.vertexFrameCursor;
		}
		if (this.selectedPaths.size > 0 || this.selectedImages.size > 0) {
			return "grab";
		}
		return "crosshair";
	}

	/** @returns true if the tool handled the event */
	public onKeyDown(
		event: KeyboardEvent,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		// Delete: plain vertex deletion (no rejoin — the path breaks apart).
		// Shift+Delete: rejoin the neighbors, same as long-press deletion.
		if (event.code === "Delete" || event.code === "Backspace") {
			if (this.selectedMeshVertices.size > 0) {
				return this.deleteSelectedMeshVertices(
					viewport,
					canvasWidth,
					canvasHeight,
				);
			}
			return this.handleDeleteSelectedAnchors(
				event.shiftKey ? "rejoin" : "break",
				viewport,
				canvasWidth,
				canvasHeight,
			);
		}

		// Ctrl+A / Meta+A: select all handles of selected paths
		if (matchKey(event, "KeyA", { ctrlOrMeta: true })) {
			return this.selectAllHandles(viewport, canvasWidth, canvasHeight);
		}

		return false;
	}

	private selectAllHandles(
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		// If neither paths nor images are selected, select all editable paths first
		if (this.selectedPaths.size === 0 && this.selectedImages.size === 0) {
			for (const {
				path,
				ancestorTransform,
			} of this.context.getAllEditablePaths()) {
				if (!this.isElementEditable(path)) continue;
				this.selectedPaths.set(path.id, path);
				this.pathAncestorTransforms.set(path.id, ancestorTransform);
			}
		}

		if (this.selectedPaths.size === 0 && this.selectedImages.size === 0) {
			return true;
		}

		for (const path of this.selectedPaths.values()) {
			for (const handle of this.extractControlPoints(
				path,
				viewport,
				canvasWidth,
				canvasHeight,
			)) {
				this.selectedHandles.add(this.getHandleKey(handle));
			}
		}
		for (const image of this.selectedImages.values()) {
			for (const handle of this.extractImageCornerHandles(
				image,
				viewport,
				canvasWidth,
				canvasHeight,
			)) {
				if (handle.type === "corner-radius") {
					this.selectedHandles.add(this.getHandleKey(handle));
				}
			}
		}

		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		return true;
	}

	/** @returns true if any anchors were deleted */
	/**
	 * Delete every selected anchor. "break" removes the segments touching each
	 * anchor and leaves the surviving runs as separate paths (no rejoin);
	 * "rejoin" reconnects the neighbors, matching long-press deletion.
	 */
	private handleDeleteSelectedAnchors(
		mode: "break" | "rejoin",
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		if (this.selectedHandles.size === 0) return false;

		// Collect selected anchor points (not control points) per path
		const anchorsByPath = new Map<
			string,
			Array<{ segmentIndex: number; pointType: "start" | "end" }>
		>();
		for (const handleKey of this.selectedHandles) {
			const [pathId, segmentIndexStr, pointType] = handleKey.split(":");
			if (pointType !== "start" && pointType !== "end") continue;
			const list = anchorsByPath.get(pathId) ?? [];
			list.push({
				segmentIndex: Number.parseInt(segmentIndexStr, 10),
				pointType,
			});
			anchorsByPath.set(pathId, list);
		}
		if (anchorsByPath.size === 0) return false;

		// Plan every path's result first so the undo-selection stash happens
		// only when a mutation is actually committed.
		const plans: Array<{
			pathId: string;
			action:
				| { kind: "erase" }
				| { kind: "update"; segments: CubicBezierSegment[] }
				| { kind: "replace"; runs: PathRun[] };
		}> = [];
		for (const [pathId, handles] of anchorsByPath) {
			const path = this.selectedPaths.get(pathId);
			if (!path) continue;

			if (mode === "rejoin") {
				const result = deleteAnchorsFromPath(path, handles);
				if (result === null) continue;
				plans.push({
					pathId,
					action:
						result === "erase"
							? { kind: "erase" }
							: { kind: "update", segments: result },
				});
				continue;
			}

			const runs = breakDeleteAnchorsFromPath(path, handles);
			if (runs === null) continue;
			plans.push({
				pathId,
				action:
					runs === "erase"
						? { kind: "erase" }
						: runs.length === 1
							? { kind: "update", segments: runs[0].segments }
							: { kind: "replace", runs },
			});
		}
		if (plans.length === 0) return false;

		// Undoing this deletion restores the anchors; stash the selection so
		// they come back selected.
		this.context.stashPathEditUndoSelection([...this.selectedHandles]);

		for (const { pathId, action } of plans) {
			this.cachedControlPoints.delete(pathId);
			if (action.kind === "erase") {
				this.context.eraseElement(pathId);
				this.selectedPaths.delete(pathId);
			} else if (action.kind === "update") {
				this.context.pathUpdate(pathId, action.segments);
				this.reloadPath(pathId);
			} else {
				// The path is cut into several new elements; stop editing the
				// original (its id no longer exists).
				this.context.replacePathWithPaths(pathId, action.runs);
				this.selectedPaths.delete(pathId);
			}
		}

		// The deleted anchors' handle keys (and any sibling CP keys pointing at
		// rebuilt segments) are stale — drop the handle selection entirely.
		this.selectedHandles.clear();

		if (this.selectedPaths.size > 0) {
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		} else {
			this.updatePathEditOverlay(null);
		}
		return true;
	}

	private isArmedToSculpt(): boolean {
		return (
			this.context.pathEditGetMode() === "sculpt" &&
			this.sculptablePaths().length > 0
		);
	}

	/** The selected paths sculpting can reshape: the unlocked ones. */
	private sculptablePaths(): Path[] {
		return [...this.selectedPaths.values()].filter(
			(path) => !this.context.isElementLocked(path.id),
		);
	}

	/**
	 * Reshape the selected paths by a stroke drawn in world space. A stroke
	 * that starts inside selected paths is added to those paths alone; one
	 * that starts outside every selected path is taken away from all of them.
	 * An open path with a fill that shows counts as the region it encloses
	 * with its ends joined by a straight line, and comes out closed. Without
	 * such a fill it is a line, redrawn where the stroke crosses it.
	 */
	private sculptSelectedPaths(
		stroke: CubicBezierSegment[],
		viewport: Viewport,
	): void {
		const targets = this.sculptablePaths().map((path) => {
			const elementT = getTransform(path);
			const ancestorT = this.pathAncestorTransforms.get(path.id);
			const t = ancestorT ? composeTransforms(ancestorT, elementT) : elementT;
			const localStroke = mapSegments(
				stroke,
				invertAffine(elementTransformToAffine(t)),
			);
			const strokeStart = getStartAnchor(localStroke[0]);
			// Local units one world unit covers, to carry the zoom into the
			// path's own space.
			const localUnit = inverseTransformVector(1, 0, t);
			// A path without a fill that shows is seen as a line where it is
			// open: closing it would stroke the line joining its ends.
			const hasFill = localAppearances(
				this.context.resolveElementAppearance(path).filters,
			).some(
				(appearance) =>
					appearance.processor === "fill" &&
					isVisibleFill(appearance as FillAppearance),
			);
			// Lines enclose nothing to start a stroke in.
			const region = hasFill
				? path.segments
				: splitIntoSubPaths(path.segments)
						.filter((subPath) => subPath.at(-1)?.isClosed === true)
						.flat();
			return {
				path,
				localStroke,
				localZoom: viewport.zoom / Math.hypot(localUnit.x, localUnit.y),
				hasFill,
				startsInside: isPointInPath(strokeStart.x, strokeStart.y, {
					segments: region,
				}),
			};
		});

		const isGrowing = targets.some(({ startsInside }) => startsInside);
		const op = isGrowing ? "add" : "subtract";
		const updates: Array<[pathId: string, segments: CubicBezierSegment[]]> = [];
		const profileUpdates: Array<
			[pathId: string, profiles: Pick<Path, "strokeWidths" | "strokeErasure">]
		> = [];
		const emptiedPathIds: string[] = [];
		for (const target of targets) {
			const { path, localStroke, localZoom, hasFill } = target;
			// A stroke that starts inside paths grows those alone; the lines
			// it crosses are redrawn either way.
			const regionOp = isGrowing && !target.startsInside ? null : op;
			if (regionOp === null && hasFill) continue;
			const segments = sculptPath(
				path.segments,
				localStroke,
				regionOp,
				localZoom,
				!hasFill,
			);
			if (!segments) continue;
			if (segments.length === 0) {
				emptiedPathIds.push(path.id);
			} else {
				updates.push([path.id, segments]);
				// The profiles sit at ratios of the path's length, which the
				// reshaping changed.
				if (path.strokeWidths?.length || path.strokeErasure?.length) {
					profileUpdates.push([
						path.id,
						{
							strokeWidths:
								path.strokeWidths &&
								carryProfile(path.strokeWidths, path.segments, segments),
							strokeErasure:
								path.strokeErasure &&
								carryProfile(path.strokeErasure, path.segments, segments),
						},
					]);
				}
			}
		}
		if (updates.length === 0 && emptiedPathIds.length === 0) return;

		this.context.stashPathEditUndoSelection([...this.selectedHandles]);
		// Handle keys point at segments the reshaping rebuilt.
		this.selectedHandles.clear();
		// One change for collaborators and for undo, outlines and profiles alike.
		this.context.transact(() => {
			if (updates.length > 0) this.context.batchPathUpdate(updates);
			for (const [pathId, profiles] of profileUpdates) {
				this.context.updateElement(pathId, profiles);
			}
			for (const pathId of emptiedPathIds) this.context.eraseElement(pathId);
		});
		for (const pathId of [...updates.map(([id]) => id), ...emptiedPathIds]) {
			this.cachedControlPoints.delete(pathId);
			this.reloadPath(pathId);
		}
	}

	/**
	 * Cut the path under the cursor open at that point — on an anchor when one
	 * is within reach, otherwise at the nearest point along a segment. An open
	 * path becomes two elements; a closed one becomes a single open path.
	 * Returns whether a cut happened.
	 */
	private tryCutAtPoint(
		world: { x: number; y: number },
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		const target = this.findCurveSiteAt(world, viewport);
		if (!target) return false;

		const runs = cutPathSegments(
			target.path.segments,
			target.segmentIndex,
			target.position,
		);
		if (!runs) return false;

		const pathId = target.path.id;
		this.context.stashPathEditUndoSelection([...this.selectedHandles]);
		this.cachedControlPoints.delete(pathId);

		if (runs.length === 1) {
			this.context.pathUpdate(pathId, runs[0].segments);
			this.reloadPath(pathId);
		} else {
			// The path becomes several new elements; stop editing the original
			// (its id no longer exists).
			this.context.replacePathWithPaths(pathId, runs);
			this.selectedPaths.delete(pathId);
		}

		// Handle keys point at segments the cut rebuilt.
		this.selectedHandles.clear();
		// One cut per arming; a cut by the alt+shift shortcut leaves the mode
		// it was made in.
		if (this.context.pathEditGetMode() === "cut") {
			this.context.pathEditSetMode("edit");
		}

		if (this.selectedPaths.size > 0) {
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		} else {
			this.updatePathEditOverlay(null);
		}
		return true;
	}

	/**
	 * Add an anchor where the cursor meets a segment, keeping the curve's
	 * shape: the segment is split at that point and the new anchor becomes
	 * the selection. Returns whether an anchor was inserted.
	 */
	private tryInsertAnchorAt(
		world: { x: number; y: number },
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		const target = this.findCurveSiteAt(world, viewport);
		if (target?.position.kind !== "edge") return false;

		const pathId = target.path.id;
		this.context.stashPathEditUndoSelection([...this.selectedHandles]);
		this.cachedControlPoints.delete(pathId);
		this.context.pathUpdate(
			pathId,
			splitSegmentAtIndex(
				target.path.segments,
				target.segmentIndex,
				target.position.t,
			),
		);
		this.reloadPath(pathId);

		// Handle keys past the split index now point at shifted segments.
		this.selectedHandles.clear();
		this.selectedHandles.add(`${pathId}:${target.segmentIndex}:end`);
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		return true;
	}

	/**
	 * Nearest point of a path under the cursor: an anchor when close, else a
	 * segment point. Searches every editable path unless `candidates` narrows it.
	 */
	private findCurveSiteAt(
		world: { x: number; y: number },
		viewport: Viewport,
		candidates = this.context.getAllEditablePaths(),
	): {
		path: Path;
		segmentIndex: number;
		position: PathCutPosition;
	} | null {
		const editable = candidates.filter(({ path }) =>
			this.isElementEditable(path),
		);

		let best: {
			path: Path;
			segmentIndex: number;
			position: PathCutPosition;
		} | null = null;

		let bestDistance =
			PathEditTool.CUT_ANCHOR_TOLERANCE_SCREEN_PX / viewport.zoom;
		for (const { path, ancestorTransform } of editable) {
			const anchor = hitTestPathAnchor(
				path,
				ancestorTransform,
				world.x,
				world.y,
				bestDistance,
			);
			if (!anchor) continue;
			bestDistance = Math.hypot(
				anchor.worldX - world.x,
				anchor.worldY - world.y,
			);
			best = {
				path,
				segmentIndex: anchor.segmentIndex,
				position: { kind: "anchor", pointType: anchor.pointType },
			};
		}
		if (best) return best;

		// No anchor nearby, so cut where the cursor meets the curve. The bezier
		// parameter is affine-invariant, which lets a t measured on the world
		// curve index the same point on the stored local segment.
		bestDistance = PathEditTool.HIT_TOLERANCE_SCREEN_PX / viewport.zoom;
		for (const { path, ancestorTransform } of editable) {
			const worldSegments = reconstructSegmentsFromWorld(
				getWorldSegments(path, ancestorTransform ?? undefined),
				path.segments,
			);
			let prevEnd: BezierPoint | null = null;
			for (let i = 0; i < worldSegments.length; i++) {
				const { distance, t } = distanceToSegment(
					world.x,
					world.y,
					worldSegments[i],
					prevEnd,
				);
				prevEnd = worldSegments[i].end;
				// Hits next to an anchor belong to the pass above.
				if (t <= 0.01 || t >= 0.99 || distance > bestDistance) continue;
				bestDistance = distance;
				best = { path, segmentIndex: i, position: { kind: "edge", t } };
			}
		}
		return best;
	}

	/**
	 * Re-select the given handles after an undo restored their anchors.
	 * Handles whose path or segment no longer exists are dropped.
	 */
	public restoreAnchorSelectionAfterUndo(
		handleKeys: string[],
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		let restored = false;
		for (const handleKey of handleKeys) {
			const [pathId, segmentIndexStr] = handleKey.split(":");
			const segmentIndex = Number.parseInt(segmentIndexStr, 10);
			const path = this.context.getPathById(pathId);
			if (!path || segmentIndex >= path.segments.length) continue;
			this.selectedPaths.set(pathId, path);
			this.cachedControlPoints.delete(pathId);
			this.selectedHandles.add(handleKey);
			restored = true;
		}
		if (!restored) return;
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
	}

	/** Select every anchor vertex and corner-radius handle of the path. */
	private selectAllVerticesOf(
		path: Path,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		for (const h of this.extractControlPoints(
			path,
			viewport,
			canvasWidth,
			canvasHeight,
		)) {
			if (
				h.type === "corner-radius" ||
				(h.type === "anchor" &&
					(h.pointType === "start" || h.pointType === "end"))
			) {
				this.selectedHandles.add(this.getHandleKey(h));
			}
		}
	}

	/**
	 * Select a handle. Superellipse-k handles have no independent selection
	 * state — clicking one selects the corresponding corner-radius instead.
	 */
	private selectHandleWithCompanion(handleKey: string): void {
		this.selectedHandles.add(this.canonicalHandleKey(handleKey));
	}

	/** Deselect a handle (canonicalized like selectHandleWithCompanion). */
	private deselectHandleWithCompanion(handleKey: string): void {
		this.selectedHandles.delete(this.canonicalHandleKey(handleKey));
	}

	/** Map superellipse-k keys to their corner-radius counterpart. */
	private canonicalHandleKey(handleKey: string): string {
		const parts = handleKey.split(":");
		if (parts.length === 3 && parts[2] === "corner-superellipse-k") {
			return `${parts[0]}:${parts[1]}:corner-radius`;
		}
		return handleKey;
	}

	private clearSelection(): void {
		this.selectedPaths.clear();
		this.selectedHandles.clear();
		this.pathAncestorTransforms.clear();
		this.cachedControlPoints.clear();
		this.updatePathEditOverlay(null);
	}

	private findHandleAtPoint(
		screenX: number,
		screenY: number,
		worldX: number,
		worldY: number,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): ControlPointHandle | null {
		// Selected paths' handles are hit-tested via the overlay channel,
		// read as-is: the caller refreshes it once per event.
		const hit = this.context.uiHitTest({ x: screenX, y: screenY });
		if (hit?.overlayKey === OVERLAY_KEYS.pathEditHandles) {
			const handle = this.resolveHandleHit(
				hit.hitId,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			if (handle) return handle;
		}

		// Unselected paths' anchors are not drawn in the overlay — keep the
		// geometric fallback (anchors only, nearest within 8px).
		return this.findUnselectedPathAnchor(worldX, worldY, viewport);
	}

	/** Map an overlay hit ("<pathId>:<segmentIndex>:<pointType>") back to the
	 *  ControlPointHandle of the corresponding selected path. */
	private resolveHandleHit(
		hitId: string,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): ControlPointHandle | null {
		const [pathId, segmentIndexStr, pointType] = hitId.split(":");
		const segmentIndex = Number(segmentIndexStr);
		const path = this.selectedPaths.get(pathId);
		const image = path ? undefined : this.selectedImages.get(pathId);
		const handles = path
			? this.extractControlPoints(path, viewport, canvasWidth, canvasHeight)
			: image
				? this.extractImageCornerHandles(
						image,
						viewport,
						canvasWidth,
						canvasHeight,
					)
				: null;
		return (
			handles?.find(
				(h) => h.segmentIndex === segmentIndex && h.pointType === pointType,
			) ?? null
		);
	}

	/** Anchors of unselected paths (to allow selecting vertices of any path). */
	private findUnselectedPathAnchor(
		worldX: number,
		worldY: number,
		viewport: Viewport,
	): ControlPointHandle | null {
		const toleranceWorld = 8 / viewport.zoom;
		const tolSq = toleranceWorld * toleranceWorld;

		let bestHandle: ControlPointHandle | null = null;
		let bestDistSq = Infinity;

		for (const {
			path,
			ancestorTransform,
		} of this.context.getAllEditablePaths()) {
			if (this.selectedPaths.has(path.id) || path.visible === false) {
				continue;
			}
			for (const handle of this.unselectedPathAnchors(
				path,
				ancestorTransform,
			)) {
				const distSq =
					(worldX - handle.worldX) ** 2 + (worldY - handle.worldY) ** 2;
				if (
					distSq <= tolSq &&
					distSq < bestDistSq &&
					!this.context.isElementLocked(path.id) &&
					this.context.isPointInsideAncestorClips(
						path.id,
						handle.worldX,
						handle.worldY,
					)
				) {
					bestHandle = handle;
					bestDistSq = distSq;
				}
			}
		}

		return bestHandle;
	}

	/**
	 * The world-space anchors of a path that has no handles of its own drawn:
	 * the start of an open path and every segment end.
	 */
	private unselectedPathAnchors(
		path: Path,
		ancestorTransform: ElementTransform | null,
	): ControlPointHandle[] {
		const worldSegs = getWorldSegments(path, ancestorTransform ?? undefined);
		const isClosedPath = path.segments.at(-1)?.isClosed === true;
		const anchor = (
			segmentIndex: number,
			pointType: "start" | "end",
			{ x, y }: Point,
		): ControlPointHandle => ({
			type: "anchor",
			pathId: path.id,
			segmentIndex,
			pointType,
			worldX: x,
			worldY: y,
			screenX: 0,
			screenY: 0,
			selected: false,
		});
		return worldSegs.flatMap((ws, i) => {
			const end = anchor(i, "end", ws.end);
			return i === 0 && path.segments[0].start && !isClosedPath && ws.start
				? [anchor(0, "start", ws.start), end]
				: [end];
		});
	}

	/**
	 * Extract all control points from path segments
	 * Caches results to avoid repeated worldToScreen conversions
	 */
	private extractControlPoints(
		path: Path,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): ControlPointHandle[] {
		// Check if viewport changed (clear cache if so)
		if (this.viewportChanged(viewport)) {
			this.cachedControlPoints.clear();
			this.lastViewport = viewport;
		}

		// Return cached if available
		const cacheKey = path.id;
		const cached = this.cachedControlPoints.get(cacheKey);
		if (cached) {
			// Update selection state without recalculating coordinates
			return cached.map((handle) => ({
				...handle,
				selected: this.selectedHandles.has(this.getHandleKey(handle)),
			}));
		}

		// Calculate and cache
		const handles: ControlPointHandle[] = [];

		// Get world-space segments (with transform applied)
		const worldSegs = getWorldSegments(
			path,
			this.pathAncestorTransforms.get(path.id) ?? undefined,
		);
		const isClosedPath =
			path.segments[path.segments.length - 1]?.isClosed === true;

		for (let i = 0; i < path.segments.length; i++) {
			const segment = path.segments[i];
			const worldSeg = worldSegs[i];

			// Start point (only for first segment of open paths;
			// closed paths represent the same vertex as last segment's end)
			if (i === 0 && segment.start && !isClosedPath && worldSeg.start) {
				const ws = worldSeg.start;
				const screen = worldToScreen(
					ws.x,
					ws.y,
					viewport,
					canvasWidth,
					canvasHeight,
				);
				handles.push({
					type: "anchor",
					pathId: path.id,
					segmentIndex: i,
					pointType: "start",
					worldX: ws.x,
					worldY: ws.y,
					screenX: screen.x,
					screenY: screen.y,
					selected: this.selectedHandles.has(`${path.id}:${i}:start`),
				});
			}

			// Control point 1
			const cp1Screen = worldToScreen(
				worldSeg.cp1.x,
				worldSeg.cp1.y,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			handles.push({
				type: "control",
				pathId: path.id,
				segmentIndex: i,
				pointType: "cp1",
				worldX: worldSeg.cp1.x,
				worldY: worldSeg.cp1.y,
				screenX: cp1Screen.x,
				screenY: cp1Screen.y,
				selected: this.selectedHandles.has(`${path.id}:${i}:cp1`),
			});

			// Control point 2
			const cp2Screen = worldToScreen(
				worldSeg.cp2.x,
				worldSeg.cp2.y,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			handles.push({
				type: "control",
				pathId: path.id,
				segmentIndex: i,
				pointType: "cp2",
				worldX: worldSeg.cp2.x,
				worldY: worldSeg.cp2.y,
				screenX: cp2Screen.x,
				screenY: cp2Screen.y,
				selected: this.selectedHandles.has(`${path.id}:${i}:cp2`),
			});

			// End point
			const endScreen = worldToScreen(
				worldSeg.end.x,
				worldSeg.end.y,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			handles.push({
				type: "anchor",
				pathId: path.id,
				segmentIndex: i,
				pointType: "end",
				worldX: worldSeg.end.x,
				worldY: worldSeg.end.y,
				screenX: endScreen.x,
				screenY: endScreen.y,
				selected: this.selectedHandles.has(`${path.id}:${i}:end`),
			});
		}

		// Corner radius handles for eligible vertices
		handles.push(
			...this.extractCornerHandles(
				path,
				worldSegs,
				viewport,
				canvasWidth,
				canvasHeight,
			),
		);

		// Cache the calculated handles
		this.cachedControlPoints.set(cacheKey, handles);

		return handles;
	}

	private extractImageCornerHandles(
		image: ImageObject,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): ControlPointHandle[] {
		if (this.viewportChanged(viewport)) {
			this.cachedControlPoints.clear();
			this.lastViewport = viewport;
		}

		const cached = this.cachedControlPoints.get(image.id);
		if (cached) {
			return cached.map((handle) => ({
				...handle,
				selected: this.selectedHandles.has(
					this.canonicalHandleKey(this.getHandleKey(handle)),
				),
			}));
		}

		const virtualPath = imageToCornerPath(image);
		const worldSegs = getWorldSegments(
			virtualPath,
			this.imageAncestorTransforms.get(image.id) ?? undefined,
		);
		const handles = this.extractCornerHandles(
			virtualPath,
			worldSegs,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		this.cachedControlPoints.set(image.id, handles);
		return handles;
	}

	private extractCornerHandles(
		path: Path,
		worldSegs: WorldBezierSegment[],
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): ControlPointHandle[] {
		const handles: ControlPointHandle[] = [];
		for (let i = 0; i < path.segments.length; i++) {
			const seg = path.segments[i];
			const isClosedPath =
				path.segments[path.segments.length - 1]?.isClosed === true;
			const isWrapped = i + 1 >= path.segments.length;
			const nextSeg =
				path.segments[i + 1] ?? (isClosedPath ? path.segments[0] : null);
			if (!nextSeg) continue;
			if (nextSeg.isMoved && !isWrapped) continue;

			const frame = this.getCornerFrame(worldSegs, i);
			if (!frame) continue;
			if (frame.turnAngle >= (170 * Math.PI) / 180) continue;
			const { vertex, bisector } = frame;

			const radius = (seg as PathSegment).cornerRadius ?? 0;

			const minDisplayDistance = PathEditTool.CORNER_HANDLE_MIN_DISTANCE;
			const displayDistance = Math.max(
				cornerArcMidpointDistance(radius, frame.turnAngle),
				minDisplayDistance,
			);
			const handleX = vertex.x + bisector.x * displayDistance;
			const handleY = vertex.y + bisector.y * displayDistance;

			const handleScreen = worldToScreen(
				handleX,
				handleY,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			handles.push({
				type: "corner-radius",
				pathId: path.id,
				segmentIndex: i,
				pointType: "corner-radius",
				worldX: handleX,
				worldY: handleY,
				screenX: handleScreen.x,
				screenY: handleScreen.y,
				selected: this.selectedHandles.has(`${path.id}:${i}:corner-radius`),
			});

			if (radius > 0) {
				const currentK = (seg as PathSegment).cornerSuperellipseN ?? 2;
				const kMaxDist = displayDistance * 0.85;
				const kMinDist = Math.max(displayDistance * 0.05, 2 / viewport.zoom);
				const t = Math.min(1, Math.max(0, (currentK + 1) / 11));
				const kDist = kMaxDist - t * (kMaxDist - kMinDist);
				const kHandleX = vertex.x + bisector.x * kDist;
				const kHandleY = vertex.y + bisector.y * kDist;
				const kHandleScreen = worldToScreen(
					kHandleX,
					kHandleY,
					viewport,
					canvasWidth,
					canvasHeight,
				);
				handles.push({
					type: "corner-superellipse-k",
					pathId: path.id,
					segmentIndex: i,
					pointType: "corner-superellipse-k",
					worldX: kHandleX,
					worldY: kHandleY,
					screenX: kHandleScreen.x,
					screenY: kHandleScreen.y,
					selected: this.selectedHandles.has(`${path.id}:${i}:corner-radius`),
				});
			}
		}
		return handles;
	}

	/**
	 * Check if viewport has changed significantly
	 */
	private viewportChanged(viewport: Viewport): boolean {
		if (!this.lastViewport) return true;

		return (
			this.lastViewport.x !== viewport.x ||
			this.lastViewport.y !== viewport.y ||
			this.lastViewport.zoom !== viewport.zoom
		);
	}

	/**
	 * Reset CPs around an anchor to {x:0, y:0} (linear).
	 * Used before Alt+anchor drag to start fresh CP creation.
	 */
	private resetAnchorCPs(
		path: Path,
		segmentIndex: number,
		pointType: "start" | "end",
	): Path {
		return {
			...path,
			segments: resetAnchorSegmentCPs(path.segments, segmentIndex, pointType),
		};
	}

	/**
	 * Alt+drag duplicate: clone every selected path as an independent element
	 * and retarget the tool's selection onto the copies so the ongoing face
	 * drag moves them. The originals are left untouched. Goes through
	 * `duplicateElements` (undo-aware) like SelectTool's alt-drag.
	 */
	private duplicateSelectedPathsForAltDrag(
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const sourceIds = [...this.selectedPaths.keys()];
		const newIds = this.context.duplicateElements(sourceIds);
		if (newIds.length === 0) return;

		this.selectedPaths.clear();
		this.selectedHandles.clear();
		this.pathAncestorTransforms.clear();
		this.cachedControlPoints.clear();

		let firstId: string | null = null;
		for (const newId of newIds) {
			const path = this.context.getPathById(newId);
			if (!path) continue;
			firstId ??= newId;
			this.selectedPaths.set(newId, path);
			this.pathAncestorTransforms.set(
				newId,
				this.context.getAncestorTransform(newId),
			);
			// Select all anchors of the copy, matching the "click a path's face
			// selects every vertex" convention.
			for (const h of this.extractControlPoints(
				path,
				viewport,
				canvasWidth,
				canvasHeight,
			)) {
				if (
					h.type === "corner-radius" ||
					(h.type === "anchor" &&
						(h.pointType === "start" || h.pointType === "end"))
				) {
					this.selectedHandles.add(this.getHandleKey(h));
				}
			}
		}

		if (firstId) this.context.pathSelect(firstId);
	}

	/** Delete a single anchor vertex from a path by handle key */
	private deleteSingleAnchor(handleKey: string): void {
		const [pathId, segIdxStr, pointType] = handleKey.split(":");
		const path = this.selectedPaths.get(pathId);
		if (!path) return;

		const deleted = {
			segmentIndex: Number(segIdxStr),
			pointType: pointType as "start" | "end",
		};
		const result = deleteAnchorFromPath(
			path,
			deleted.segmentIndex,
			deleted.pointType,
		);
		if (result === null) return;

		// Undoing this deletion restores the anchor; stash the selection so it
		// comes back as it was.
		this.context.stashPathEditUndoSelection([...this.selectedHandles]);

		if (result === "erase") {
			// Not enough anchors for a valid path: erase the element
			this.context.eraseElement(pathId);
			this.selectedPaths.delete(pathId);
			this.cachedControlPoints.delete(pathId);
			this.selectedHandles.clear();
			return;
		}

		const survivingKeys = [...this.selectedHandles].flatMap((key) => {
			const [id, segmentIndex, type] = key.split(":");
			if (id !== pathId) return [];
			if (type !== "start" && type !== "end" && type !== "corner-radius") {
				return [];
			}
			const shifted = shiftAnchorAfterDelete(path.segments, deleted, {
				segmentIndex: Number(segmentIndex),
				pointType: type === "start" ? "start" : "end",
			});
			if (!shifted) return [];
			// An open path's first anchor has no corner to round.
			if (type === "corner-radius" && shifted.pointType === "start") return [];
			return [
				`${pathId}:${shifted.segmentIndex}:${type === "corner-radius" ? type : shifted.pointType}`,
			];
		});

		this.context.pathUpdate(pathId, result);
		this.reloadPath(pathId);
		this.cachedControlPoints.delete(pathId);

		// reloadPath dropped the handles of the path, whose segments shifted.
		for (const key of survivingKeys) this.selectedHandles.add(key);
	}

	/**
	 * Determine at pointerDown time whether a CP handle should mirror its
	 * opposite handle during drag. Uses current segment geometry.
	 */
	private shouldMirrorHandle(path: Path, handle: ControlPointHandle): boolean {
		const seg = path.segments[handle.segmentIndex];
		const lastSeg = path.segments[path.segments.length - 1];
		const isClosedPath = lastSeg?.isClosed === true;

		if (handle.pointType === "cp1") {
			const prevSeg =
				handle.segmentIndex > 0
					? path.segments[handle.segmentIndex - 1]
					: isClosedPath
						? path.segments[path.segments.length - 1]
						: null;
			if (!prevSeg) return false;
			const anchor = getStartAnchor(seg, prevSeg?.end);
			const absCP1 = resolveCP1(seg.cp1, anchor);
			const absCP2 = resolveCP2(prevSeg.cp2, prevSeg.end);
			return this.areHandlesSymmetric(
				anchor.x,
				anchor.y,
				absCP1.x,
				absCP1.y,
				absCP2.x,
				absCP2.y,
			);
		}

		if (handle.pointType === "cp2") {
			const nextSeg =
				handle.segmentIndex < path.segments.length - 1
					? path.segments[handle.segmentIndex + 1]
					: isClosedPath
						? path.segments[0]
						: null;
			if (!nextSeg) return false;
			const absCP2 = resolveCP2(seg.cp2, seg.end);
			const nextAnchor = getStartAnchor(nextSeg, seg.end);
			const absNextCP1 = resolveCP1(nextSeg.cp1, nextAnchor);
			return this.areHandlesSymmetric(
				seg.end.x,
				seg.end.y,
				absCP2.x,
				absCP2.y,
				absNextCP1.x,
				absNextCP1.y,
			);
		}

		return false;
	}

	/**
	 * Check if two control points are approximately symmetric around an anchor.
	 * Returns true if angle difference is ~180° and distance ratio is ~1.
	 */
	private areHandlesSymmetric(
		anchorX: number,
		anchorY: number,
		cp1X: number,
		cp1Y: number,
		cp2X: number,
		cp2Y: number,
	): boolean {
		const dx1 = cp1X - anchorX;
		const dy1 = cp1Y - anchorY;
		const dx2 = cp2X - anchorX;
		const dy2 = cp2Y - anchorY;

		const dist1 = Math.sqrt(dx1 * dx1 + dy1 * dy1);
		const dist2 = Math.sqrt(dx2 * dx2 + dy2 * dy2);

		// Both handles collapsed onto the anchor → not meaningful to mirror
		if (dist1 < 1e-6 && dist2 < 1e-6) return false;
		// One handle is collapsed → not symmetric
		if (dist1 < 1e-6 || dist2 < 1e-6) return false;

		// Distance ratio check (within 10%)
		const ratio = dist1 / dist2;
		if (ratio < 0.9 || ratio > 1.1) return false;

		// Angle difference check (should be ~π, tolerance ±5°)
		const angle1 = Math.atan2(dy1, dx1);
		const angle2 = Math.atan2(dy2, dx2);
		let angleDiff = Math.abs(angle1 - angle2);
		if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;

		const tolerance = (5 * Math.PI) / 180; // 5 degrees
		return Math.abs(angleDiff - Math.PI) < tolerance;
	}

	/**
	 * Update a control point and return new segments.
	 * Mirror behavior for cp1/cp2 is determined by state.mirrorFlags (set at pointerDown)
	 * unless breakTangent is true (Alt key), which forces independent movement.
	 */

	/** @returns true if a face was subdivided */

	/**
	 * World position of the anchor a CP handle stems from, or undefined when
	 * the handle is not a CP.
	 */
	private getCPAnchorWorld(
		handle: ControlPointHandle,
	): { x: number; y: number } | undefined {
		if (handle.pointType !== "cp1" && handle.pointType !== "cp2") return;
		const path = this.selectedPaths.get(handle.pathId);
		if (!path) return;
		const worldSegs = getWorldSegments(
			path,
			this.pathAncestorTransforms.get(handle.pathId) ?? undefined,
		);
		const segment = worldSegs[handle.segmentIndex];
		if (handle.pointType === "cp2") return segment.end;
		const prevIndex =
			handle.segmentIndex > 0 ? handle.segmentIndex - 1 : worldSegs.length - 1;
		return segment.start ?? worldSegs[prevIndex].end;
	}

	/**
	 * Shift-constrain a handle drag delta: a dragged CP snaps to 45° steps
	 * around its anchor, anything else moves along 45° steps from the press.
	 */
	private constrainHandleDelta(
		state: Extract<DragState, { mode: "controlPointDrag" }>,
		deltaX: number,
		deltaY: number,
	): [number, number] {
		const primaryStart = state.startPositions.get(state.primaryHandleKey);
		if (!state.cpAnchor || !primaryStart) return constrainAxis(deltaX, deltaY);

		const { x: anchorX, y: anchorY } = state.cpAnchor;
		const [armX, armY] = constrainAxis(
			primaryStart.x + deltaX - anchorX,
			primaryStart.y + deltaY - anchorY,
		);
		return [anchorX + armX - primaryStart.x, anchorY + armY - primaryStart.y];
	}

	private updateControlPoint(
		state: Extract<DragState, { mode: "controlPointDrag" }>,
		segments: CubicBezierSegment[],
		handle: ControlPointHandle,
		newX: number,
		newY: number,
		breakTangent = false,
	): CubicBezierSegment[] {
		// newX/newY are world-space coordinates.
		// Compute inverseTransform helper to convert world→local for writing back to segments.
		const path = this.selectedPaths.get(handle.pathId);
		const ancestorT = this.pathAncestorTransforms.get(handle.pathId) ?? null;
		const toLocal = (wx: number, wy: number): { x: number; y: number } => {
			if (!path) return { x: wx, y: wy };
			const t = getTransform(path);
			const composedT = ancestorT ? composeTransforms(ancestorT, t) : t;
			if (isIdentityTransform(composedT)) return { x: wx, y: wy };
			return inverseTransform(wx, wy, composedT);
		};

		// World-space segments for angle/distance mirror calculations
		const worldSegs = path
			? getWorldSegments(path, ancestorT ?? undefined)
			: null;

		// Use structured clone instead of JSON.stringify for better performance
		const newSegments: CubicBezierSegment[] = segments.map((seg) => ({
			...seg,
			start: seg.start ? { ...seg.start } : undefined,
			cp1: { ...seg.cp1 },
			cp2: { ...seg.cp2 },
			end: { ...seg.end },
		}));
		const segment = newSegments[handle.segmentIndex];
		const lastSeg = newSegments[newSegments.length - 1];
		const isClosedPath = lastSeg?.isClosed === true;
		const prevSegment =
			handle.segmentIndex > 0
				? newSegments[handle.segmentIndex - 1]
				: isClosedPath
					? newSegments[newSegments.length - 1]
					: undefined;
		const nextSegment =
			handle.segmentIndex < newSegments.length - 1
				? newSegments[handle.segmentIndex + 1]
				: isClosedPath
					? newSegments[0]
					: undefined;

		const newLocalPoint = toLocal(newX, newY);

		switch (handle.pointType) {
			case "start": {
				if (segment.start) {
					segment.start = newLocalPoint;
					if (prevSegment) {
						prevSegment.end = newLocalPoint;
					}
				}
				break;
			}
			case "cp1": {
				const startAnchor = getStartAnchor(segment, prevSegment?.end);
				segment.cp1 = toRelativeCP1(newLocalPoint, startAnchor);

				if (prevSegment && !breakTangent) {
					const mirrorFlag = state.mirrorFlags.get(this.getHandleKey(handle));
					if (mirrorFlag === true) {
						// Mirror cp2 of prevSegment in world space
						const worldSeg = worldSegs?.[handle.segmentIndex];
						const prevWorldSeg =
							worldSegs?.[
								handle.segmentIndex > 0
									? handle.segmentIndex - 1
									: worldSegs.length - 1
							];
						if (worldSeg && prevWorldSeg) {
							const anchorWorld = worldSeg.start ?? prevWorldSeg.end;
							const anchorWX = anchorWorld.x;
							const anchorWY = anchorWorld.y;

							// Old cp1 world position (from handle's recorded world coords)
							const oldCp1Handle = state.startPositions.get(
								this.getHandleKey(handle),
							);
							const oldCp1WX = oldCp1Handle?.x ?? worldSeg.cp1.x;
							const oldCp1WY = oldCp1Handle?.y ?? worldSeg.cp1.y;

							const oldAngle = Math.atan2(
								oldCp1WY - anchorWY,
								oldCp1WX - anchorWX,
							);
							const oldDist = Math.sqrt(
								(oldCp1WX - anchorWX) ** 2 + (oldCp1WY - anchorWY) ** 2,
							);
							const newAngle = Math.atan2(newY - anchorWY, newX - anchorWX);
							const newDist = Math.sqrt(
								(newX - anchorWX) ** 2 + (newY - anchorWY) ** 2,
							);

							const angleChange = newAngle - oldAngle;
							const distanceRatio = oldDist > 0 ? newDist / oldDist : 1;

							// Use original position from drag start to avoid exponential drift
							const mirrorSource = state.mirrorSources.get(
								this.getHandleKey(handle),
							);
							const cp2World = mirrorSource ?? prevWorldSeg.cp2;
							const cp2Angle = Math.atan2(
								cp2World.y - anchorWY,
								cp2World.x - anchorWX,
							);
							const cp2Dist = Math.sqrt(
								(cp2World.x - anchorWX) ** 2 + (cp2World.y - anchorWY) ** 2,
							);
							const newCp2WX =
								anchorWX +
								Math.cos(cp2Angle + angleChange) * cp2Dist * distanceRatio;
							const newCp2WY =
								anchorWY +
								Math.sin(cp2Angle + angleChange) * cp2Dist * distanceRatio;

							prevSegment.cp2 = toRelativeCP2(
								toLocal(newCp2WX, newCp2WY),
								prevSegment.end,
							);
						}
					}
				}
				break;
			}
			case "cp2": {
				segment.cp2 = toRelativeCP2(newLocalPoint, segment.end);

				if (nextSegment && !breakTangent) {
					const mirrorFlag = state.mirrorFlags.get(this.getHandleKey(handle));
					if (mirrorFlag === true) {
						// Mirror cp1 of nextSegment in world space
						const worldSeg = worldSegs?.[handle.segmentIndex];
						const nextWorldSeg =
							worldSegs?.[
								handle.segmentIndex < (worldSegs?.length ?? 0) - 1
									? handle.segmentIndex + 1
									: 0
							];
						if (worldSeg && nextWorldSeg) {
							const anchorWX = worldSeg.end.x;
							const anchorWY = worldSeg.end.y;

							// Old cp2 world position (from handle's recorded world coords)
							const oldCp2Handle = state.startPositions.get(
								this.getHandleKey(handle),
							);
							const oldCp2WX = oldCp2Handle?.x ?? worldSeg.cp2.x;
							const oldCp2WY = oldCp2Handle?.y ?? worldSeg.cp2.y;

							const oldAngle = Math.atan2(
								oldCp2WY - anchorWY,
								oldCp2WX - anchorWX,
							);
							const oldDist = Math.sqrt(
								(oldCp2WX - anchorWX) ** 2 + (oldCp2WY - anchorWY) ** 2,
							);
							const newAngle = Math.atan2(newY - anchorWY, newX - anchorWX);
							const newDist = Math.sqrt(
								(newX - anchorWX) ** 2 + (newY - anchorWY) ** 2,
							);

							const angleChange = newAngle - oldAngle;
							const distanceRatio = oldDist > 0 ? newDist / oldDist : 1;

							// Use original position from drag start to avoid exponential drift
							const mirrorSource = state.mirrorSources.get(
								this.getHandleKey(handle),
							);
							const cp1World = mirrorSource ?? nextWorldSeg.cp1;
							const cp1Angle = Math.atan2(
								cp1World.y - anchorWY,
								cp1World.x - anchorWX,
							);
							const cp1Dist = Math.sqrt(
								(cp1World.x - anchorWX) ** 2 + (cp1World.y - anchorWY) ** 2,
							);
							const newCp1WX =
								anchorWX +
								Math.cos(cp1Angle + angleChange) * cp1Dist * distanceRatio;
							const newCp1WY =
								anchorWY +
								Math.sin(cp1Angle + angleChange) * cp1Dist * distanceRatio;

							const nextAnchorLocal = getStartAnchor(nextSegment, segment.end);
							nextSegment.cp1 = toRelativeCP1(
								toLocal(newCp1WX, newCp1WY),
								nextAnchorLocal,
							);
						}
					}
				}
				break;
			}
			case "end": {
				segment.end = newLocalPoint;

				const nextSeg =
					handle.segmentIndex < newSegments.length - 1
						? newSegments[handle.segmentIndex + 1]
						: isClosedPath
							? newSegments[0]
							: undefined;

				if (nextSeg?.start) {
					nextSeg.start = newLocalPoint;
				}
				break;
			}
		}

		return newSegments;
	}

	/**
	 * Apply the drag's radius delta to this path's selected corner-radius
	 * handles, each clamped to fit its own corner.
	 */
	private handleCornerRadiusDrag(
		state: Extract<DragState, { mode: "cornerRadiusDrag" }>,
		path: Path,
		handles: ControlPointHandle[],
		delta: number,
	): PathSegment[] {
		const newSegments = path.segments.map((seg) => ({ ...seg }));
		const crHandles = handles.filter((h) => h.pointType === "corner-radius");
		if (crHandles.length === 0) return newSegments as PathSegment[];

		// World-space segments give each corner the turn angle its clamp needs
		const worldSegs = getWorldSegments(
			path,
			this.pathAncestorTransforms.get(path.id) ??
				this.imageAncestorTransforms.get(path.id) ??
				undefined,
		);

		for (const handle of crHandles) {
			const key = this.getHandleKey(handle);
			const startRadius = state.startRadii.get(key) ?? 0;
			const newRadius = Math.max(0, startRadius + delta);

			const frame = this.getCornerFrame(worldSegs, handle.segmentIndex);
			if (!frame) continue;

			const seg = newSegments[handle.segmentIndex];
			const vertex = seg.end;
			const nextSeg = newSegments[handle.segmentIndex + 1] ?? newSegments[0];

			// Clamp so the arc meets each adjacent segment within half its chord
			const segStart =
				seg.start ??
				(handle.segmentIndex > 0
					? newSegments[handle.segmentIndex - 1].end
					: vertex);
			const inChord = Math.sqrt(
				(vertex.x - segStart.x) ** 2 + (vertex.y - segStart.y) ** 2,
			);
			const outChord = Math.sqrt(
				(nextSeg.end.x - vertex.x) ** 2 + (nextSeg.end.y - vertex.y) ** 2,
			);
			const maxRadius =
				Math.min(inChord, outChord) /
				2 /
				cornerTrimDistance(1, frame.turnAngle);

			(seg as PathSegment).cornerRadius = Math.min(newRadius, maxRadius);
		}

		return newSegments as PathSegment[];
	}

	/**
	 * Compute the corner radius delta by projecting the screen-space drag
	 * movement onto the inner bisector at the clicked handle's vertex.
	 * Returns the delta from startRadius, or null if computation fails.
	 */
	private computeCornerRadiusDelta(
		state: Extract<DragState, { mode: "cornerRadiusDrag" }>,
		screenX: number,
		screenY: number,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): number | null {
		const primary = this.getPrimaryCornerHandle(state);
		if (!primary) return null;
		const { handle, worldSegs } = primary;

		const frame = this.getCornerFrame(worldSegs, handle.segmentIndex);
		if (!frame) return null;
		const { vertex, bisector } = frame;

		// Convert bisector to screen space via worldToScreen (handles viewport rotation)
		const vertexScreen = worldToScreen(
			vertex.x,
			vertex.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		const bisEndScreen = worldToScreen(
			vertex.x + bisector.x,
			vertex.y + bisector.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		let bisScreenX = bisEndScreen.x - vertexScreen.x;
		let bisScreenY = bisEndScreen.y - vertexScreen.y;
		const bisScreenLen = Math.sqrt(
			bisScreenX * bisScreenX + bisScreenY * bisScreenY,
		);
		if (bisScreenLen < 1e-12) return null;
		bisScreenX /= bisScreenLen;
		bisScreenY /= bisScreenLen;

		// Screen-space drag delta from drag start position
		const dx = screenX - state.startScreenX;
		const dy = screenY - state.startScreenY;

		// Project screen drag onto screen-space bisector (pixels),
		// then divide by bisScreenLen to convert back to world units.
		// bisScreenLen ≈ zoom (1 world unit → zoom screen pixels),
		// so this is equivalent to screenProjection / zoom at rotation=0.
		// The handle rides the arc's midpoint, which moves
		// cornerArcMidpointDistance(1, φ) per unit of radius.
		return (
			(dx * bisScreenX + dy * bisScreenY) /
			bisScreenLen /
			cornerArcMidpointDistance(1, frame.turnAngle)
		);
	}

	/**
	 * Apply the drag's k delta to this path's selected
	 * corner-superellipse-k handles.
	 */
	private handleSuperellipseKDrag(
		state: Extract<DragState, { mode: "superellipseKDrag" }>,
		path: Path,
		handles: ControlPointHandle[],
		delta: number,
	): PathSegment[] {
		const newSegments = path.segments.map((seg) => ({ ...seg }));
		const kHandles = handles.filter(
			(h) => h.pointType === "corner-superellipse-k",
		);

		for (const handle of kHandles) {
			const key = this.getHandleKey(handle);
			const startK = state.startSuperellipseKs.get(key) ?? 2;
			const newK = Math.min(10, Math.max(-1, startK + delta));
			(newSegments[handle.segmentIndex] as PathSegment).cornerSuperellipseN =
				newK;
		}

		return newSegments as PathSegment[];
	}

	/**
	 * Compute the k delta from the clicked handle: the pointer projected onto
	 * its inner bisector maps to a k value, measured against its start k.
	 */
	private computeSuperellipseKDelta(
		state: Extract<DragState, { mode: "superellipseKDrag" }>,
		worldX: number,
		worldY: number,
		zoom: number,
	): number | null {
		const primary = this.getPrimaryCornerHandle(state);
		if (!primary) return null;
		const { handle, path, worldSegs } = primary;

		const newK = this.computeSuperellipseK(
			worldSegs,
			path.segments,
			handle,
			worldX,
			worldY,
			zoom,
		);
		if (newK === null) return null;
		return (
			newK - (state.startSuperellipseKs.get(this.getHandleKey(handle)) ?? 2)
		);
	}

	/**
	 * The clicked handle a corner drag measures from, with its path's world
	 * segments. Null when the click deselected it, so the drag changes nothing.
	 */
	private getPrimaryCornerHandle(state: DraggingStateBase): {
		handle: ControlPointHandle;
		path: Path;
		worldSegs: WorldBezierSegment[];
	} | null {
		const handle = state.handles.get(state.primaryHandleKey);
		if (!handle) return null;
		const path = this.selectedPaths.get(handle.pathId);
		if (path) {
			const worldSegs = getWorldSegments(
				path,
				this.pathAncestorTransforms.get(path.id) ?? undefined,
			);
			return { handle, path, worldSegs };
		}
		const image = this.selectedImages.get(handle.pathId);
		if (!image) return null;
		const virtualPath = imageToCornerPath(image);
		const worldSegs = getWorldSegments(
			virtualPath,
			this.imageAncestorTransforms.get(image.id) ?? undefined,
		);
		return { handle, path: virtualPath, worldSegs };
	}

	/**
	 * Compute k value from pointer position projected onto the inner bisector.
	 * k=2 when projection equals kMaxDist; k=10 when projection equals kMinDist.
	 */
	private computeSuperellipseK(
		worldSegs: WorldBezierSegment[],
		localSegs: CubicBezierSegment[],
		handle: ControlPointHandle,
		worldX: number,
		worldY: number,
		zoom: number,
	): number | null {
		const cornerRadius =
			(localSegs[handle.segmentIndex] as PathSegment).cornerRadius ?? 0;
		if (cornerRadius <= 0) return null;

		const frame = this.getCornerFrame(worldSegs, handle.segmentIndex);
		if (!frame) return null;
		const { vertex, bisector } = frame;

		const projection =
			(worldX - vertex.x) * bisector.x + (worldY - vertex.y) * bisector.y;

		const minDisplayDistance = 15 / zoom;
		const displayDistance = Math.max(
			cornerArcMidpointDistance(cornerRadius, frame.turnAngle),
			minDisplayDistance,
		);
		const kMaxDist = displayDistance * 0.85;
		const kMinDist = Math.max(displayDistance * 0.05, 2 / zoom);
		const clamped = Math.min(kMaxDist, Math.max(kMinDist, projection));
		// innermost (kMaxDist, away from vertex) → k=-1 (notch), outermost (kMinDist, near vertex) → k=10 (squircle)
		const t = (kMaxDist - clamped) / Math.max(1e-9, kMaxDist - kMinDist);
		const raw = -1 + t * 11;
		// Snap to default (k=2) within 4 screen-px deadzone
		const kRange = 11; // total k span: -1 to 10
		const worldRange = Math.max(1e-9, kMaxDist - kMinDist);
		const snapThreshold = (4 / zoom / worldRange) * kRange;
		return Math.abs(raw - 2) < snapThreshold ? 2 : raw;
	}

	/**
	 * Locate the corner at worldSegs[segmentIndex].end: its inner bisector and
	 * the angle the path turns there. Null when either side has no direction.
	 */
	private getCornerFrame(
		worldSegs: WorldBezierSegment[],
		segmentIndex: number,
	): { vertex: Point; bisector: Point; turnAngle: number } | null {
		const ws = worldSegs[segmentIndex];
		const vertex = ws.end;

		// Incoming direction from world-space segments (cp2 is absolute in world segs)
		let inDx = vertex.x - ws.cp2.x;
		let inDy = vertex.y - ws.cp2.y;
		if (inDx * inDx + inDy * inDy < 1e-12) {
			const segStart =
				ws.start ??
				(segmentIndex > 0 ? worldSegs[segmentIndex - 1].end : vertex);
			inDx = vertex.x - segStart.x;
			inDy = vertex.y - segStart.y;
		}
		const inLen = Math.sqrt(inDx * inDx + inDy * inDy);
		if (inLen < 1e-12) return null;
		inDx /= inLen;
		inDy /= inLen;

		// Outgoing direction from world-space segments (cp1 is absolute in world segs)
		const nextWs = worldSegs[segmentIndex + 1] ?? worldSegs[0];
		let outDx = nextWs.cp1.x - vertex.x;
		let outDy = nextWs.cp1.y - vertex.y;
		if (outDx * outDx + outDy * outDy < 1e-12) {
			outDx = nextWs.end.x - vertex.x;
			outDy = nextWs.end.y - vertex.y;
		}
		const outLen = Math.sqrt(outDx * outDx + outDy * outDy);
		if (outLen < 1e-12) return null;
		outDx /= outLen;
		outDy /= outLen;

		// Inner angle bisector: (-inDir + outDir)
		const bisX = outDx - inDx;
		const bisY = outDy - inDy;
		const bisLen = Math.sqrt(bisX * bisX + bisY * bisY);
		if (bisLen < 1e-12) return null;

		const dotProduct = inDx * outDx + inDy * outDy;
		return {
			vertex,
			bisector: { x: bisX / bisLen, y: bisY / bisLen },
			turnAngle: Math.acos(Math.max(-1, Math.min(1, dotProduct))),
		};
	}

	public refreshUI(): void {
		// Re-fetch selected paths from document so undo/redo and lock changes are reflected
		for (const pathId of this.selectedPaths.keys()) this.reloadPath(pathId);
		for (const meshId of this.selectedMeshes.keys()) {
			const latest = this.context.getElement(meshId);
			if (latest && isMesh(latest) && this.isElementEditable(latest)) {
				this.selectedMeshes.set(meshId, latest);
			} else {
				this.selectedMeshes.delete(meshId);
				this.meshAncestorTransforms.delete(meshId);
				for (const key of this.selectedMeshVertices) {
					if (parseMeshVertexKey(key).meshId === meshId) {
						this.selectedMeshVertices.delete(key);
					}
				}
			}
		}
		for (const imageId of this.selectedImages.keys()) {
			const latest = this.context.getElement(imageId);
			if (latest && latest.type === "image" && this.isElementEditable(latest)) {
				this.selectedImages.set(imageId, latest);
			} else {
				this.selectedImages.delete(imageId);
				this.imageAncestorTransforms.delete(imageId);
				for (const key of this.selectedHandles) {
					if (key.startsWith(`${imageId}:`)) this.selectedHandles.delete(key);
				}
			}
		}
		if (
			this.hover.elementId &&
			this.context.isElementLocked(this.hover.elementId)
		) {
			this.hover = NO_HOVER;
		}
		this.cachedControlPoints.clear();

		const vp = this.context.getViewport();
		if (!vp) return;

		this.updatePathEditUI(vp.viewport, vp.canvasWidth, vp.canvasHeight);
	}

	private updateMarqueeOverlay(marquee: MarqueeSelectionUIData | null): void {
		this.context.uiSetOverlay(
			OVERLAY_KEYS.pathEditMarquee,
			marquee
				? {
						zIndex: OVERLAY_Z.marquee,
						primitives: buildMarqueeOverlay(marquee, UI_THEME),
					}
				: null,
		);
	}

	private updatePathEditOverlay(data: PathEditUIData | null): void {
		this.context.uiSetOverlay(
			OVERLAY_KEYS.pathEditHandles,
			data
				? {
						zIndex: OVERLAY_Z.pathEdit,
						primitives: buildPathEditOverlay(data, UI_THEME),
					}
				: null,
		);
		if (!data) {
			this.vertexFrame = null;
			this.updateVertexFrameOverlay(null);
		}
	}

	private updateVertexFrameOverlay(data: SelectionUIData | null): void {
		this.context.uiSetOverlay(
			OVERLAY_KEYS.pathEditVertexFrame,
			data
				? {
						zIndex: OVERLAY_Z.selection,
						primitives: buildSelectionOverlay(data, UI_THEME),
					}
				: null,
		);
	}

	/**
	 * Replace a selected path's segments mid-edit, so outlines and
	 * world↔local conversion stay in step with the commit.
	 */
	private setEditedSegments(
		pathId: string,
		segments: CubicBezierSegment[],
	): void {
		const path = this.selectedPaths.get(pathId);
		if (!path) return;
		this.selectedPaths.set(pathId, { ...path, segments });
	}

	/** Re-read a selected path and its ancestor transform after a commit. */
	private isElementEditable(element: AnyArtObject): boolean {
		return (
			element.visible !== false && !this.context.isElementLocked(element.id)
		);
	}

	private reloadPath(pathId: string): void {
		const latest = this.context.getPathById(pathId);
		if (!latest || !this.isElementEditable(latest)) {
			this.selectedPaths.delete(pathId);
			this.pathAncestorTransforms.delete(pathId);
			for (const key of this.selectedHandles) {
				if (key.startsWith(`${pathId}:`)) this.selectedHandles.delete(key);
			}
			return;
		}
		// Handle keys hold segment indices, which point at other vertices once
		// segments come or go.
		const previous = this.selectedPaths.get(pathId);
		if (
			previous?.segments.length !== latest.segments.length ||
			Boolean(previous.segments.at(-1)?.isClosed) !==
				Boolean(latest.segments.at(-1)?.isClosed)
		) {
			for (const key of this.selectedHandles) {
				if (key.startsWith(`${pathId}:`)) this.selectedHandles.delete(key);
			}
		}
		this.selectedPaths.set(pathId, latest);
		this.pathAncestorTransforms.set(
			pathId,
			this.context.getAncestorTransform(pathId),
		);
	}

	private updatePathEditUI(
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const strokePath =
			this.dragState.mode === "lasso"
				? this.dragState.path
				: this.dragState.mode === "sculpt"
					? flattenToPoints(this.dragState.session.getPreviewSegments())
					: null;
		const hoverPath = this.buildHoverPathUIData();
		this.vertexFrame = this.currentVertexFrame(viewport.zoom);
		if (!this.vertexFrame) {
			this.hoveredRotateCorner = null;
		}
		this.refreshVertexFrameOverlay(viewport.zoom);

		if (
			this.selectedPaths.size === 0 &&
			this.selectedMeshes.size === 0 &&
			this.selectedImages.size === 0 &&
			!strokePath
		) {
			this.updatePathEditOverlay(hoverPath ? { paths: [], hoverPath } : null);
			return;
		}

		this.syncElementSelectionToSelectedVertices();

		const paths = [
			...Array.from(this.selectedPaths.values()).map((path) =>
				this.toPathOverlayEntry(
					path.id,
					this.extractControlPoints(path, viewport, canvasWidth, canvasHeight),
					getWorldSegments(
						path,
						this.pathAncestorTransforms.get(path.id) ?? undefined,
					),
				),
			),
			...Array.from(this.selectedImages.values()).map((image) =>
				this.toPathOverlayEntry(
					image.id,
					this.extractImageCornerHandles(
						image,
						viewport,
						canvasWidth,
						canvasHeight,
					),
					getWorldSegments(
						imageToCornerPath(image, buildImageRoundedOutline(image)),
						this.imageAncestorTransforms.get(image.id) ?? undefined,
					),
				),
			),
		];

		const additionalOutlines = this.collectBlendOutlinesForSelection();
		const meshCages = this.buildMeshCageUIData();

		this.updatePathEditOverlay({
			paths,
			meshCages: meshCages.length > 0 ? meshCages : undefined,
			additionalOutlines:
				additionalOutlines.length > 0 ? additionalOutlines : undefined,
			hoverPath,
			longPressRing: this.longPressRing ?? undefined,
			// Copy: the overlay sink freezes this array in dev builds, but
			// dragState.path keeps growing via push() on every pointer move.
			lassoPath: strokePath ? [...strokePath] : undefined,
		});

		// Publish selected anchor info for ActionsPanel
		const selectedAnchors: Array<{
			pathId: string;
			segmentIndex: number;
			pointType: "start" | "end";
			isEndpoint: boolean;
		}> = [];

		for (const handleKey of this.selectedHandles) {
			const [pathId, segmentIndexStr, pointType] = handleKey.split(":");
			if (pointType !== "start" && pointType !== "end") continue;
			const segmentIndex = Number.parseInt(segmentIndexStr, 10);
			const path = this.selectedPaths.get(pathId);
			if (!path) continue;

			// A closed path already links its last end back to its first start,
			// so neither counts as an endpoint that could be joined.
			const isEndpoint =
				!path.segments.at(-1)?.isClosed &&
				((segmentIndex === 0 && pointType === "start") ||
					(segmentIndex === path.segments.length - 1 && pointType === "end"));

			selectedAnchors.push({
				pathId,
				segmentIndex,
				pointType: pointType as "start" | "end",
				isEndpoint,
			});
		}

		this.context.pathEditUpdateSelectedAnchors(selectedAnchors);
	}

	/**
	 * The vertex frame: the frame the running frame drag shows, or a padded
	 * world-axis frame around the selected anchors.
	 */
	private currentVertexFrame(zoom: number): SelectionFrame | null {
		const ds = this.dragState;
		if (ds.mode === "vertexFrameResize") {
			return { ...ds.frame, bounds: ds.bounds };
		}
		if (ds.mode === "vertexFrameRotate") {
			return transformFrame(ds.frame, rotationAbout(ds.center, ds.angle));
		}

		const points = [...this.selectedAnchorsByPath()].flatMap(
			([pathId, anchors]) => {
				const path = this.selectedPaths.get(pathId);
				if (!path) return [];
				const worldSegs = getWorldSegments(
					path,
					this.pathAncestorTransforms.get(pathId) ?? undefined,
				);
				return anchors.flatMap(({ segmentIndex, pointType }) => {
					const segment = worldSegs[segmentIndex];
					const point = pointType === "start" ? segment?.start : segment?.end;
					return point ? [point] : [];
				});
			},
		);
		if (points.length === 0) return null;

		const minX = Math.min(...points.map((p) => p.x));
		const minY = Math.min(...points.map((p) => p.y));
		const maxX = Math.max(...points.map((p) => p.x));
		const maxY = Math.max(...points.map((p) => p.y));
		return worldFrame(
			expandBounds(
				{ minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
				PathEditTool.VERTEX_FRAME_PADDING_PX / zoom,
			),
		);
	}

	/**
	 * Makes every path / mesh that owns at least one selected vertex the element
	 * selection, so the color swatch and other element-bound UI target them.
	 * Keeps the current selection while no vertex is selected.
	 */
	private syncElementSelectionToSelectedVertices(): void {
		const vertexPathIds = new Set(
			[...this.selectedHandles].map((key) => key.split(":")[0]),
		);
		const ids = vertexPathIds
			.intersection(this.selectedPaths)
			.union(vertexPathIds.intersection(this.selectedImages))
			.union(
				new Set(
					[...this.selectedMeshVertices].map(
						(key) => parseMeshVertexKey(key).meshId,
					),
				),
			);
		if (ids.size === 0) return;

		const current = new Set(this.context.getSelectedElementIds());
		if (current.symmetricDifference(ids).size === 0) return;
		this.dropWholeElementFrame();
		this.context.selectionSelectMultiple([...ids]);
	}

	/**
	 * Drop the selection frame selectWholeElement drew. Paths and meshes are
	 * edited through their own handles, so the frame goes before they take the
	 * element selection; selecting them sets the selection bounds again.
	 */
	private dropWholeElementFrame(): void {
		this.context.uiUpdateSelectionUI(null);
	}

	/** The selected anchors of the selected paths, grouped by path. */
	private selectedAnchorsByPath(): Map<string, AnchorRef[]> {
		const anchors = [...this.selectedHandles].flatMap((key): AnchorRef[] => {
			const [pathId, segmentIndex, pointType] = key.split(":");
			if (pointType !== "start" && pointType !== "end") return [];
			if (!this.selectedPaths.has(pathId)) return [];
			return [{ pathId, segmentIndex: Number(segmentIndex), pointType }];
		});
		return Map.groupBy(anchors, (anchor) => anchor.pathId);
	}

	/**
	 * Start a resize or rotation drag when the pointer grabs the vertex frame.
	 * Returns whether it did.
	 */
	private beginVertexFrameDrag(
		event: PointerEventData,
		world: Point,
		viewport: Viewport,
	): boolean {
		const frame = this.vertexFrame;
		const grab = this.vertexFrameGrabAt(event, world, viewport);
		if (!frame || !grab) return false;

		const targets = [...this.selectedAnchorsByPath()].flatMap(
			([pathId, anchors]): VertexFrameTarget[] => {
				const path = this.selectedPaths.get(pathId);
				return path ? [{ pathId, segments: path.segments, anchors }] : [];
			},
		);

		if (grab !== "rotate") {
			this.dragState = {
				mode: "vertexFrameResize",
				frame,
				padding: PathEditTool.VERTEX_FRAME_PADDING_PX / viewport.zoom,
				handle: grab,
				bounds: { ...frame.bounds, flipX: false, flipY: false },
				targets,
				startX: world.x,
				startY: world.y,
				hasMoved: false,
			};
			if (this.hoveredRotateCorner !== null) {
				this.hoveredRotateCorner = null;
				this.refreshVertexFrameOverlay(viewport.zoom);
			}
			return true;
		}

		const center = frameCenter(frame);
		this.dragState = {
			mode: "vertexFrameRotate",
			frame,
			center,
			startAngle: Math.atan2(world.y - center.y, world.x - center.x),
			angle: 0,
			targets,
			hasMoved: false,
		};
		if (this.hoveredRotateCorner !== null) {
			this.hoveredRotateCorner = null;
			this.refreshVertexFrameOverlay(viewport.zoom);
		}
		return true;
	}

	/**
	 * Preview the drag-start segments of `targets` with their selected anchors
	 * mapped through `worldMap`, an affine in world space.
	 */
	private previewVertexFrameMap(
		targets: VertexFrameTarget[],
		worldMap: Affine2D,
	): void {
		for (const { pathId, segments, anchors } of targets) {
			const path = this.selectedPaths.get(pathId);
			if (!path) continue;
			const ancestorT = this.pathAncestorTransforms.get(pathId) ?? null;
			const t = getTransform(path);
			const placement = elementTransformToAffine(
				ancestorT ? composeTransforms(ancestorT, t) : t,
			);
			const mapped = mapAnchors(
				segments,
				anchors,
				mapWithin(worldMap, placement),
			);
			this.setEditedSegments(pathId, mapped);
			this.context.previewSegments(pathId, mapped);
			this.cachedControlPoints.delete(pathId);
		}
	}

	/**
	 * Mark what a click here would pick up: a ring on an anchor, and the outline
	 * of an unselected path or element with the path's vertices. The ring and
	 * the vertices live in the path-edit overlay, so it is rebuilt only when the
	 * hover target changes.
	 */
	private updateHover(
		event: PointerEventData,
		world: Point,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		const target = this.findHoverTarget(
			event,
			world,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		this.context.uiSetHoveredElement(target.elementId);
		if (
			target.handleKey === this.hover.handleKey &&
			target.elementId === this.hover.elementId
		) {
			return false;
		}
		this.hover = target;
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		return true;
	}

	/**
	 * The hover target under the pointer, following the same precedence as
	 * onPointerDown. Already selected anchors, paths and elements, and spots
	 * where the press grabs the vertex frame or a mesh handle, mark nothing.
	 */
	private findHoverTarget(
		event: PointerEventData,
		world: Point,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): HoverTarget {
		if (
			this.vertexFrameCursor ||
			this.findMeshHandleAtPoint(event.x, event.y)
		) {
			return NO_HOVER;
		}

		const handle = this.findHandleAtPoint(
			event.x,
			event.y,
			world.x,
			world.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		if (handle) {
			if (this.context.isElementLocked(handle.pathId)) return NO_HOVER;
			const handleKey = this.getHandleKey(handle);
			if (
				!this.selectedPaths.has(handle.pathId) &&
				!this.selectedImages.has(handle.pathId)
			) {
				return { handleKey, elementId: handle.pathId };
			}
			return handle.type === "anchor" && !this.selectedHandles.has(handleKey)
				? { handleKey, elementId: null }
				: NO_HOVER;
		}

		const target = this.pickTargetAt(world, viewport);
		if (target?.path) {
			return this.selectedPaths.has(target.path.id)
				? NO_HOVER
				: { handleKey: null, elementId: target.path.id };
		}
		if (
			!target?.element ||
			this.selectedMeshes.has(target.element.id) ||
			this.selectedImages.has(target.element.id)
		) {
			return NO_HOVER;
		}
		return { handleKey: null, elementId: target.element.id };
	}

	/** Vertices of the hovered unselected path, or undefined off a path. */
	private buildHoverPathUIData(): PathEditUIData["hoverPath"] {
		const path =
			this.hover.elementId && this.context.getPathById(this.hover.elementId);
		if (!path) return undefined;
		const anchors = this.unselectedPathAnchors(
			path,
			this.context.getAncestorTransform(path.id),
		);
		const hovered = anchors.find(
			(anchor) => this.getHandleKey(anchor) === this.hover.handleKey,
		);
		return {
			anchors: anchors.map((anchor) => ({
				x: anchor.worldX,
				y: anchor.worldY,
			})),
			hoveredAnchor: hovered ? { x: hovered.worldX, y: hovered.worldY } : null,
		};
	}

	/**
	 * The cursor the vertex frame offers under a hovering pointer, or null off
	 * the frame. Path handles drawn over the frame win, as they do on press.
	 */
	private refreshVertexFrameOverlay(zoom: number): void {
		this.updateVertexFrameOverlay(
			this.vertexFrame &&
				createSelectionUIData(this.vertexFrame, zoom, true, {
					hoveredRotateCorner:
						this.dragState.mode === "idle" ? this.hoveredRotateCorner : null,
				}),
		);
	}

	private vertexFrameRotateCornerAt(
		world: Point,
		viewport: Viewport,
	): RotateCornerIndex | null {
		if (!this.vertexFrame || this.vertexFrameCursor !== "crosshair") {
			return null;
		}
		if (hitTestRotationHandle(world.x, world.y, this.vertexFrame, viewport)) {
			return null;
		}
		return hitTestRotationCorner(world.x, world.y, this.vertexFrame, viewport);
	}

	private vertexFrameCursorAt(
		event: PointerEventData,
		world: Point,
		viewport: Viewport,
	): string | null {
		const grab = this.vertexFrameGrabAt(event, world, viewport);
		if (!this.vertexFrame || !grab) return null;
		return grab === "rotate"
			? "crosshair"
			: getResizeCursor(grab, this.vertexFrame.matrix, viewport.rotation);
	}

	/**
	 * The vertex frame part under the pointer: a resize handle, the rotation
	 * zone, or null. The selected paths' own handles drawn over the frame win.
	 */
	private vertexFrameGrabAt(
		event: PointerEventData,
		world: Point,
		viewport: Viewport,
	): ResizeHandle | "rotate" | null {
		const frame = this.vertexFrame;
		if (!frame) return null;
		const hit = this.context.uiHitTest({ x: event.x, y: event.y });
		if (hit?.overlayKey === OVERLAY_KEYS.pathEditHandles) return null;

		// Resize handles come first: the padding keeps the frame at least
		// 24px tall, so a straight run of anchors puts its side handles inside
		// the corners' rotation zones.
		const handle = hitTestResizeHandle(
			world.x,
			world.y,
			createFrameHandles(frame),
			viewport,
		);
		if (handle) return handle;
		return hitTestRotationZone(world.x, world.y, frame, viewport)
			? "rotate"
			: null;
	}

	/**
	 * When editing paths that belong to a blend (a key object or its spine),
	 * collect that blend's key + spine outlines so the spine is visible as
	 * non-editable context while editing inside the blend.
	 */
	private collectBlendOutlinesForSelection(): WorldBezierSegment[][] {
		const editedIds = new Set(this.selectedPaths.keys());
		if (editedIds.size === 0) return [];

		const result: WorldBezierSegment[][] = [];
		const seen = new Set<string>();
		for (const obj of Object.values(this.context.getObjects())) {
			if (!isBlend(obj) || seen.has(obj.id)) continue;
			const belongs =
				obj.objectIds.some((id) => editedIds.has(id)) ||
				(obj.spineSourceId != null && editedIds.has(obj.spineSourceId));
			if (!belongs) continue;
			seen.add(obj.id);
			for (const outline of blendKeyOutlines(
				obj,
				(id) => this.context.getElement(id) ?? undefined,
				(id) => this.context.getAncestorTransform(id),
			)) {
				result.push(outline);
			}
		}
		return result;
	}

	/**
	 * What a press at a point lands on: the element painted frontmost under
	 * the pointer, not the group it sits in. An unlocked image, text, … there
	 * is picked up whole; otherwise the frontmost unlocked path is, which
	 * findPathAtPoint's deep search would also reach through a non-path
	 * element painted over it.
	 */
	private pickTargetAt(
		world: { x: number; y: number },
		viewport: Viewport,
	):
		| { path: Path; element?: never }
		| { element: AnyArtObject; path?: never }
		| null {
		const tolerance = PathEditTool.HIT_TOLERANCE_SCREEN_PX / viewport.zoom;
		const leaf = this.context.findLeafElementAtPoint(
			world.x,
			world.y,
			tolerance,
		);
		if (leaf && !isPath(leaf) && !this.context.isElementLocked(leaf.id)) {
			return { element: leaf };
		}
		const path = this.context.findPathAtPoint(
			world.x,
			world.y,
			tolerance,
			true,
		);
		return path ? { path } : null;
	}

	private toPathOverlayEntry(
		pathId: string,
		handles: ControlPointHandle[],
		worldSegs: WorldBezierSegment[],
	): PathEditUIData["paths"][number] {
		return {
			pathId,
			controlPoints: handles.map((handle) => ({
				...handle,
				hovered: this.getHandleKey(handle) === this.hover.handleKey,
			})),
			segments: worldSegs.map((worldSeg) => ({
				start: worldSeg.start
					? { x: worldSeg.start.x, y: worldSeg.start.y }
					: undefined,
				cp1: { x: worldSeg.cp1.x, y: worldSeg.cp1.y },
				cp2: { x: worldSeg.cp2.x, y: worldSeg.cp2.y },
				end: { x: worldSeg.end.x, y: worldSeg.end.y },
			})),
		};
	}

	private selectImageCornersWhere(
		predicate: (point: Point) => boolean,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		for (const image of this.selectedImages.values()) {
			const virtualPath = imageToCornerPath(image);
			const worldSegs = getWorldSegments(
				virtualPath,
				this.imageAncestorTransforms.get(image.id) ?? undefined,
			);
			const handles = this.extractImageCornerHandles(
				image,
				viewport,
				canvasWidth,
				canvasHeight,
			);
			for (let i = 0; i < worldSegs.length; i++) {
				const handle = handles.find(
					(h) => h.type === "corner-radius" && h.segmentIndex === i,
				);
				if (
					predicate(worldSegs[i].end) ||
					(handle && predicate({ x: handle.worldX, y: handle.worldY }))
				) {
					this.selectedHandles.add(`${image.id}:${i}:corner-radius`);
				}
			}
		}
	}

	private pruneUnselectedImages(): void {
		for (const imageId of [...this.selectedImages.keys()]) {
			const hasSelectedCorner = [...this.selectedHandles].some((key) =>
				key.startsWith(`${imageId}:`),
			);
			if (!hasSelectedCorner) {
				this.selectedImages.delete(imageId);
				this.imageAncestorTransforms.delete(imageId);
				this.cachedControlPoints.delete(imageId);
			}
		}
	}

	/**
	 * Pick up a whole element that has no editable vertices of its own (image,
	 * mesh container, …) so it can be selected and dragged from this tool, the
	 * way a direct-selection tool does. Paths keep their anchor-level handling.
	 *
	 * @returns true when an element was picked up.
	 */
	private selectWholeElement(
		element: AnyArtObject,
		world: { x: number; y: number },
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		// A cage already in this session keeps the marquee, so vertices inside it
		// stay selectable by dragging over them.
		if (isMesh(element) && this.selectedMeshes.has(element.id)) return false;
		const bounds = this.context.getBounds(element.id);
		if (!bounds) return false;

		this.selectedPaths.clear();
		this.selectedHandles.clear();
		this.pathAncestorTransforms.clear();
		this.selectedMeshVertices.clear();
		this.selectedMeshes.clear();
		this.meshAncestorTransforms.clear();
		this.selectedImages.clear();
		this.imageAncestorTransforms.clear();
		this.cachedControlPoints.clear();
		if (isMesh(element)) {
			// Hand the cage over for editing, same as a carried-over selection.
			this.selectedMeshes.set(element.id, element);
			this.meshAncestorTransforms.set(
				element.id,
				this.context.getAncestorTransform(element.id),
			);
		} else if (element.type === "image") {
			this.selectedImages.set(element.id, element);
			this.imageAncestorTransforms.set(
				element.id,
				this.context.getAncestorTransform(element.id),
			);
			for (const handle of this.extractImageCornerHandles(
				element,
				viewport,
				canvasWidth,
				canvasHeight,
			)) {
				if (handle.type === "corner-radius") {
					this.selectedHandles.add(this.getHandleKey(handle));
				}
			}
		}
		this.context.elementSelect(element.id, bounds);

		const layerId = this.context.getCurrentLayerId();
		this.dragState = layerId
			? {
					mode: "elementDrag",
					elementId: element.id,
					layerId,
					startX: world.x,
					startY: world.y,
					originTransform: getTransform(element),
					ancestorT: this.context.getAncestorTransform(element.id),
					hasMoved: false,
				}
			: { mode: "idle" };

		if (element.type === "image") {
			this.dropWholeElementFrame();
		} else {
			this.context.uiRefreshSelectionUI(false);
		}
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		return true;
	}

	// ── Mesh warp cage editing ────────────────────────────────────────────

	/** Replace the cage-vertex selection with a single vertex. */
	private selectOnlyMeshVertex(meshId: string, vertexIndex: number): void {
		this.selectedMeshVertices.clear();
		this.selectedMeshVertices.add(meshVertexKey(meshId, vertexIndex));
	}

	/** Selected vertex indices of one mesh, ascending. */
	private selectedVertexIndicesOf(meshId: string): number[] {
		const indices: number[] = [];
		for (const key of this.selectedMeshVertices) {
			const parsed = parseMeshVertexKey(key);
			if (parsed.meshId === meshId) indices.push(parsed.vertexIndex);
		}
		return indices.sort((a, b) => a - b);
	}

	/** Add every visible cage vertex whose world position passes `contains`. */
	private selectMeshVerticesWhere(
		contains: (world: { x: number; y: number }) => boolean,
	): void {
		for (const mesh of this.selectedMeshes.values()) {
			mesh.vertices.forEach((vertex, vi) => {
				if (vertex.hidden) return;
				if (!contains(this.meshLocalToWorld(mesh, vertex))) return;
				this.selectedMeshVertices.add(meshVertexKey(mesh.id, vi));
			});
		}
	}

	/** Selected vertex indices grouped per mesh. */
	private selectedVertexIndicesByMesh(): Map<string, number[]> {
		const byMesh = new Map<string, number[]>();
		for (const key of this.selectedMeshVertices) {
			const { meshId, vertexIndex } = parseMeshVertexKey(key);
			const indices = byMesh.get(meshId);
			if (indices) indices.push(vertexIndex);
			else byMesh.set(meshId, [vertexIndex]);
		}
		return byMesh;
	}

	/** Reads the overlay as-is: the caller refreshes it once per event. */
	private findMeshHandleAtPoint(
		screenX: number,
		screenY: number,
	):
		| { meshId: string; kind: "vertex"; vertexIndex: number }
		| {
				meshId: string;
				kind: "cp";
				vertexIndex: number;
				neighborIndex: number;
		  }
		| null {
		if (this.selectedMeshes.size === 0) return null;
		const hit = this.context.uiHitTest({ x: screenX, y: screenY });
		if (hit?.overlayKey !== OVERLAY_KEYS.pathEditHandles) return null;
		if (hit.hitId.startsWith("meshv:")) {
			const [, meshId, vi] = hit.hitId.split(":");
			return { meshId, kind: "vertex", vertexIndex: Number.parseInt(vi, 10) };
		}
		if (hit.hitId.startsWith("meshcp:")) {
			const [, meshId, vi, ni] = hit.hitId.split(":");
			return {
				meshId,
				kind: "cp",
				vertexIndex: Number.parseInt(vi, 10),
				neighborIndex: Number.parseInt(ni, 10),
			};
		}
		return null;
	}

	private handleMeshDragMove(
		ds: Extract<DragState, { mode: "meshVertexDrag" | "meshCpDrag" }>,
		world: { x: number; y: number },
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const stored = this.selectedMeshes.get(ds.meshId);
		if (!stored) return;
		const local = this.meshWorldToLocal(stored, world);
		const draft = ds.draft;
		// Snapshot for the cross-handle rotation below: it needs the cage as it
		// was before this frame's edit.
		const previousVertices = draft.vertices.map((vertex) => ({
			...vertex,
			handles: { ...vertex.handles },
		}));

		if (ds.mode === "meshVertexDrag") {
			// One shared delta measured from where the pointer grabbed, not from
			// the vertex: a click that lands a few px off the vertex (the hit
			// tolerance) must not teleport it onto the cursor.
			const deltaX = local.x - ds.startX;
			const deltaY = local.y - ds.startY;
			if (
				!ds.hasMoved &&
				Math.hypot(deltaX, deltaY) * viewport.zoom <= this.dragStartThresholdPx
			) {
				// Pointer jitter during a click is not a drag.
				return;
			}
			for (const origin of ds.origins) {
				this.moveDraftVertex(
					draft,
					origin.index,
					origin.x + deltaX,
					origin.y + deltaY,
				);
			}
		} else {
			writeMeshCPHandle(
				draft.vertices,
				draft.faces,
				ds.vertexIndex,
				ds.neighborIndex,
				local,
			);
		}

		// Cage edits can shift positions derived vertices reference.
		// `src` stays untouched throughout: the warp parametrization survives.
		syncDerivedVertices(draft.vertices, draft.faces);
		// Split lines leaving a moved edge turn with it, so bending a boundary
		// handle bends the interior instead of creasing at the cut.
		rotateDerivedCrossHandles(previousVertices, draft.vertices, draft.faces);
		ds.hasMoved = true;

		const layerId = this.context.getCurrentLayerId();
		if (layerId) {
			this.context.previewDeformation([
				{
					elementId: draft.id,
					layerId,
					updates: { vertices: draft.vertices, faces: draft.faces },
				},
			]);
		}
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
	}

	/**
	 * Move one draft cage vertex (and its handles) to a mesh-local target.
	 * Edge-derived vertices are projected back onto their owning root segment
	 * and re-parametrized, so they keep tracking the edge they belong to.
	 */
	private moveDraftVertex(
		draft: MeshArtObject,
		vertexIndex: number,
		targetX: number,
		targetY: number,
	): void {
		slideMeshVertex(draft.vertices, draft.faces, vertexIndex, targetX, targetY);
	}

	/**
	 * Alt-drag fan: rebuild the vertex's CP handles from the vertex outwards in
	 * mesh-local space, at the pointer's distance. An explicit vertex keeps its
	 * handles on their neighbors and turns the fan with the pointer; a derived
	 * one lines them up with the pointer so sliding it never kinks the curve.
	 */
	private handleMeshFanMove(
		ds: Extract<DragState, { mode: "meshFanDrag" }>,
		world: { x: number; y: number },
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const stored = this.selectedMeshes.get(ds.meshId);
		if (!stored) return;
		const local = this.meshWorldToLocal(stored, world);
		const draft = ds.draft;
		const vertex = draft.vertices[ds.vertexIndex];
		if (!vertex) return;

		if (!applyMeshHandleFan(ds.fan, vertex, local, viewport.zoom)) return;

		syncDerivedVertices(draft.vertices, draft.faces);
		ds.hasMoved = true;

		const layerId = this.context.getCurrentLayerId();
		if (layerId) {
			this.context.previewDeformation([
				{
					elementId: draft.id,
					layerId,
					updates: { vertices: draft.vertices, faces: draft.faces },
				},
			]);
		}
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
	}

	/** @returns true when a cage edge near `world` gained a new vertex. */
	private splitMeshEdgeAt(
		world: { x: number; y: number },
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		const layerId = this.context.getCurrentLayerId();
		if (!layerId) return false;
		for (const mesh of this.selectedMeshes.values()) {
			if (this.context.isElementLocked(mesh.id)) continue;
			const local = this.meshWorldToLocal(mesh, world);

			// Closest cage edge within tolerance, measured in screen px.
			const best = findClosestMeshEdgePoint(
				mesh.vertices,
				mesh.faces,
				local,
				(onEdge) => {
					const pw = this.meshLocalToWorld(mesh, onEdge);
					return Math.hypot(pw.x - world.x, pw.y - world.y) * viewport.zoom;
				},
			);
			if (!best || best.dist > PathEditTool.MESH_EDGE_SPLIT_TOLERANCE_PX) {
				continue;
			}

			// Map the edge parameter to the face's logical axis: edges 0/2 run
			// along u (t = u / 1-u), edges 1/3 along v. The other coordinate is
			// pinned to the clicked edge so the cut inserts the vertex there.
			const value = best.edgeIdx <= 1 ? best.t : 1 - best.t;
			const isU = best.edgeIdx % 2 === 0;
			const clickU = isU ? value : best.edgeIdx === 1 ? 1 : 0;
			const clickV = isU ? (best.edgeIdx === 0 ? 0 : 1) : value;
			const result = subdivideWarpFace(
				mesh.vertices,
				mesh.faces,
				best.faceIdx,
				clickU,
				clickV,
				isU ? { u: true } : { v: true },
			);
			if (!result) return false;
			syncDerivedVertices(result.vertices, result.faces);
			// The vertex the user placed is theirs to move: it holds its own
			// position instead of riding the edge it was cut on. The one the cut
			// left on the far side stays derived. Promoting materializes the
			// effective curves first, so the cage keeps its shape.
			const vertices =
				promoteWarpVertexToExplicit(
					result.vertices,
					result.faces,
					result.centerIdx,
				) ?? result.vertices;
			this.context.applyDeformation([
				{
					elementId: mesh.id,
					layerId,
					updates: { vertices, faces: result.faces },
				},
			]);
			this.selectedMeshes.set(mesh.id, {
				...mesh,
				vertices,
				faces: result.faces,
			});
			this.selectOnlyMeshVertex(mesh.id, result.centerIdx);
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
			return true;
		}
		return false;
	}

	/** @returns true when a selected mesh face was subdivided at `world`. */
	private subdivideMeshFaceAt(
		world: { x: number; y: number },
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		const layerId = this.context.getCurrentLayerId();
		if (!layerId) return false;
		for (const mesh of this.selectedMeshes.values()) {
			if (this.context.isElementLocked(mesh.id)) continue;
			const local = this.meshWorldToLocal(mesh, world);
			for (let fi = 0; fi < mesh.faces.length; fi++) {
				const face = mesh.faces[fi];
				if (face.type !== "quad") continue;
				if (
					!pointInBezierFace(mesh.vertices, mesh.faces, face, local.x, local.y)
				) {
					continue;
				}
				const { u, v } = bilinearUV(
					mesh.vertices,
					face.verts,
					local.x,
					local.y,
				);
				const result = subdivideWarpFace(mesh.vertices, mesh.faces, fi, u, v);
				if (!result) return false;
				syncDerivedVertices(result.vertices, result.faces);
				this.context.applyDeformation([
					{
						elementId: mesh.id,
						layerId,
						updates: { vertices: result.vertices, faces: result.faces },
					},
				]);
				this.selectedMeshes.set(mesh.id, {
					...mesh,
					vertices: result.vertices,
					faces: result.faces,
				});
				this.selectOnlyMeshVertex(mesh.id, result.centerIdx);
				this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
				return true;
			}
		}
		return false;
	}

	/** Promote a derived cage vertex to explicit, preserving the curve shape. */
	private promoteMeshVertexToExplicit(
		meshId: string,
		vertexIndex: number,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const mesh = this.selectedMeshes.get(meshId);
		if (!mesh || this.context.isElementLocked(meshId)) return;
		const layerId = this.context.getCurrentLayerId();
		if (!layerId) return;

		const promoted = promoteWarpVertexToExplicit(
			mesh.vertices,
			mesh.faces,
			vertexIndex,
		);
		if (!promoted) return; // already explicit
		syncDerivedVertices(promoted, mesh.faces);
		this.context.applyDeformation([
			{ elementId: meshId, layerId, updates: { vertices: promoted } },
		]);
		this.selectedMeshes.set(meshId, { ...mesh, vertices: promoted });
		this.selectOnlyMeshVertex(meshId, vertexIndex);
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
	}

	/** @returns true when at least one selected cage vertex was deleted. */
	private deleteSelectedMeshVertices(
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean {
		const layerId = this.context.getCurrentLayerId();
		if (!layerId) return false;

		let deletedAny = false;
		for (const [meshId, indices] of this.selectedVertexIndicesByMesh()) {
			const mesh = this.selectedMeshes.get(meshId);
			if (!mesh || this.context.isElementLocked(meshId)) continue;
			// The initial four corners are protected.
			const targets = indices.filter((index) => index >= 4);
			if (targets.length === 0) continue;

			// deleteMeshVertex renumbers the remaining vertices (and drops split
			// siblings), so each removal is re-resolved by position rather than by
			// the stale index. A target already gone as a sibling is skipped.
			let vertices = mesh.vertices;
			let faces = mesh.faces;
			let changed = false;
			const positions = targets.map((index) => ({ ...mesh.vertices[index] }));
			for (const position of positions) {
				const index = vertices.findIndex(
					(v) =>
						Math.abs(v.x - position.x) < 1e-6 &&
						Math.abs(v.y - position.y) < 1e-6,
				);
				if (index < 4) continue;
				// A vertex the user promoted goes back to being derived rather than
				// away: it was part of the cage before they made it explicit, and
				// removing it would leave the cut line it anchors half-attached.
				const demoted = demoteWarpVertexToDerived(vertices, faces, index);
				if (demoted) {
					vertices = demoted;
					changed = true;
					continue;
				}
				const result = deleteMeshVertex(vertices, faces, index, 4);
				if (result.vertices.length === vertices.length) continue;
				vertices = result.vertices;
				faces = result.faces;
				changed = true;
			}
			if (!changed) continue;

			syncDerivedVertices(vertices, faces);
			this.context.applyDeformation([
				{ elementId: meshId, layerId, updates: { vertices, faces } },
			]);
			this.selectedMeshes.set(meshId, { ...mesh, vertices, faces });
			deletedAny = true;
		}
		if (!deletedAny) return false;

		this.selectedMeshVertices.clear();
		this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		return true;
	}

	private meshComposedTransform(mesh: MeshArtObject): ElementTransform {
		const ancestor = this.meshAncestorTransforms.get(mesh.id) ?? null;
		return ancestor
			? composeTransforms(ancestor, getTransform(mesh))
			: getTransform(mesh);
	}

	private meshLocalToWorld(
		mesh: MeshArtObject,
		point: { x: number; y: number },
	): { x: number; y: number } {
		const t = this.meshComposedTransform(mesh);
		if (isIdentityTransform(t)) return { x: point.x, y: point.y };
		return applyTransformToPoint(point.x, point.y, t);
	}

	private meshWorldToLocal(
		mesh: MeshArtObject,
		point: { x: number; y: number },
	): { x: number; y: number } {
		const t = this.meshComposedTransform(mesh);
		if (isIdentityTransform(t)) return { x: point.x, y: point.y };
		return inverseTransform(point.x, point.y, t);
	}

	private buildMeshCageUIData(): NonNullable<PathEditUIData["meshCages"]> {
		const cages: NonNullable<PathEditUIData["meshCages"]> = [];
		const ds = this.dragState;
		for (const stored of this.selectedMeshes.values()) {
			const mesh =
				(ds.mode === "meshVertexDrag" ||
					ds.mode === "meshCpDrag" ||
					ds.mode === "meshFanDrag") &&
				ds.meshId === stored.id
					? ds.draft
					: stored;
			const toWorld = (p: { x: number; y: number }) =>
				this.meshLocalToWorld(stored, p);

			const edges = collectMeshEdgeCurves(mesh.vertices, mesh.faces).map(
				({ curve }) => ({
					start: toWorld(curve[0]),
					cp1: toWorld(curve[1]),
					cp2: toWorld(curve[2]),
					end: toWorld(curve[3]),
				}),
			);

			const handles: MeshCageHandle[] = [];
			mesh.vertices.forEach((vertex, vi) => {
				if (vertex.hidden) return;
				const w = toWorld(vertex);
				handles.push({
					id: `meshv:${mesh.id}:${vi}`,
					handleType: "mesh-vertex",
					worldX: w.x,
					worldY: w.y,
					isDerived: vertex.positionSource != null,
					selected: this.selectedMeshVertices.has(meshVertexKey(mesh.id, vi)),
				});
			});

			// CP handles: around every selected vertex, both edge sides, filtered
			// to CPs that actually drive the rendered curve. Two adjacent selected
			// vertices would emit the same handle twice, so ids are deduped.
			const emittedCps = new Set<string>();
			for (const vi of this.selectedVertexIndicesOf(mesh.id)) {
				if (!mesh.vertices[vi]) continue;
				for (const { ownerIdx, neighborIdx, cp } of collectMeshCPHandles(
					mesh.vertices,
					mesh.faces,
					vi,
				)) {
					const id = `meshcp:${mesh.id}:${ownerIdx}:${neighborIdx}`;
					if (emittedCps.has(id)) continue;
					emittedCps.add(id);
					const cpWorld = toWorld(cp);
					const ownerWorld = toWorld(mesh.vertices[ownerIdx]);
					handles.push({
						id,
						handleType: "mesh-cp",
						worldX: cpWorld.x,
						worldY: cpWorld.y,
						stemWorldX: ownerWorld.x,
						stemWorldY: ownerWorld.y,
						selected: false,
					});
				}
			}

			// World AABB of the cage, matching what the select tool draws as the
			// element's bounding box (cage vertices + handles).
			const localBounds = calculateMeshCoordinateBounds(mesh.vertices);
			const corners = [
				toWorld({ x: localBounds.minX, y: localBounds.minY }),
				toWorld({ x: localBounds.maxX, y: localBounds.minY }),
				toWorld({ x: localBounds.maxX, y: localBounds.maxY }),
				toWorld({ x: localBounds.minX, y: localBounds.maxY }),
			];
			const xs = corners.map((c) => c.x);
			const ys = corners.map((c) => c.y);
			const minX = Math.min(...xs);
			const minY = Math.min(...ys);
			const maxX = Math.max(...xs);
			const maxY = Math.max(...ys);

			cages.push({
				meshId: mesh.id,
				bounds: {
					minX,
					minY,
					maxX,
					maxY,
					width: maxX - minX,
					height: maxY - minY,
				},
				edges,
				handles,
			});
		}
		return cages;
	}

	private startLongPressTimer(
		worldX: number,
		worldY: number,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		this.cancelLongPressTimer();
		this.longPressTimer = setTimeout(() => {
			this.longPressTimer = null;
			this.longPressRing = { worldX, worldY };
			this.updatePathEditUI(viewport, canvasWidth, canvasHeight);
		}, LONG_PRESS_MS);
	}

	private cancelLongPressTimer(): void {
		if (this.longPressTimer != null) {
			clearTimeout(this.longPressTimer);
			this.longPressTimer = null;
		}
	}

	private clearLongPressRing(): void {
		this.cancelLongPressTimer();
		this.longPressRing = null;
	}
}

/** Selection key for one cage vertex. Mesh ids never contain ":". */
function meshVertexKey(meshId: string, vertexIndex: number): string {
	return `${meshId}:${vertexIndex}`;
}

function parseMeshVertexKey(key: string): {
	meshId: string;
	vertexIndex: number;
} {
	const separator = key.lastIndexOf(":");
	return {
		meshId: key.slice(0, separator),
		vertexIndex: Number.parseInt(key.slice(separator + 1), 10),
	};
}

/** Shift-constrain a drag delta to 45° steps, matching SelectTool's move. */
function constrainDragDelta(
	deltaX: number,
	deltaY: number,
	shiftKey: boolean,
): [number, number] {
	return shiftKey ? constrainAxis(deltaX, deltaY) : [deltaX, deltaY];
}

/**
 * `bounds` shrunk by `inset` on every side. A side too short to shrink that
 * far collapses onto its centre.
 */
function insetBounds(bounds: BoundingBox, inset: number): BoundingBox {
	const halfWidth = Math.max(bounds.width / 2 - inset, 0);
	const halfHeight = Math.max(bounds.height / 2 - inset, 0);
	const centerX = (bounds.minX + bounds.maxX) / 2;
	const centerY = (bounds.minY + bounds.maxY) / 2;
	return {
		minX: centerX - halfWidth,
		minY: centerY - halfHeight,
		maxX: centerX + halfWidth,
		maxY: centerY + halfHeight,
		width: halfWidth * 2,
		height: halfHeight * 2,
	};
}

/** Pressure, tilt and twist of a pointer sample, for a stroke record. */
function strokeSampleAttributes({
	pressure,
	tiltX,
	tiltY,
	twist,
}: Pick<PointerEventData, "pressure" | "tiltX" | "tiltY" | "twist">) {
	return { pressure, tiltX, tiltY, twist };
}

function flattenToPoints(segments: CubicBezierSegment[]): Point[] {
	const flat = flattenBezierPath(segments);
	return Array.from({ length: flat.length / 2 }, (_, index) => ({
		x: flat[index * 2],
		y: flat[index * 2 + 1],
	}));
}

function imageToCornerPath(
	image: ImageObject,
	segments: PathSegment[] = buildImageCornerPathSegments(image),
): Path {
	return {
		id: image.id,
		type: "path",
		opacity: image.opacity,
		blendMode: image.blendMode,
		transform: image.transform,
		segments,
	};
}

function extractImageCornerValues(segments: PathSegment[]): {
	cornerRadius: ImageObject["cornerRadius"];
	cornerSuperellipseN: ImageObject["cornerSuperellipseN"];
} {
	const radii: [number, number, number, number] = [
		segments[0]?.cornerRadius ?? 0,
		segments[1]?.cornerRadius ?? 0,
		segments[2]?.cornerRadius ?? 0,
		segments[3]?.cornerRadius ?? 0,
	];
	const ns: [number, number, number, number] = [
		segments[0]?.cornerSuperellipseN ?? 2,
		segments[1]?.cornerSuperellipseN ?? 2,
		segments[2]?.cornerSuperellipseN ?? 2,
		segments[3]?.cornerSuperellipseN ?? 2,
	];
	return {
		cornerRadius: radii.some((r) => r > 0) ? radii : undefined,
		cornerSuperellipseN: ns.some((n) => n !== 2) ? ns : undefined,
	};
}
