import {
	createDefaultDocument,
	createIdentityTransform,
} from "../document/factory";
import { listLayers } from "../document/layerTree";
import type {
	BinaryDocumentResource,
	BrushSettings,
	Color,
	Document,
	Path,
	PathSegment,
	RawRGBA,
	StrokeAppearance,
} from "../schema";
import { calculateElementBounds } from "../utils/geometry/elementBounds";
import { expandBounds } from "../utils/geometry/primitives/box";
import { createNullProtoRecord, deepClone } from "../utils/lang";
import { readStoredBrushSize, readStoredWetBleedRatio } from "./access";

export interface BrushStrokePreviewOptions {
	brushSettings: BrushSettings | BrushSettings;
	textureFile: BinaryDocumentResource | null;
	segments: PathSegment[];
	width: number;
	height: number;
	strokeColor?: Color;
	backgroundColor?: RawRGBA;
}

interface BrushStrokePreviewScene {
	document: Document;
	pathId: string;
	bounds: {
		centerX: number;
		centerY: number;
		width: number;
		height: number;
	};
	scale: number;
	backgroundColor: RawRGBA;
}

const DEFAULT_BACKGROUND_COLOR: RawRGBA = { r: 0, g: 0, b: 0, a: 0 };
const DEFAULT_STROKE_COLOR: Color = { type: "rgb", r: 0, g: 0, b: 0, a: 1 };
const PREVIEW_DOCUMENT_ID = "brush-preview-document";
const PREVIEW_PATH_ID = "brush-preview-path";

export function createBrushStrokePreviewScene(
	options: BrushStrokePreviewOptions,
): BrushStrokePreviewScene {
	const path = createBrushStrokePreviewPath(
		options.segments,
		options.brushSettings,
		options.strokeColor ?? DEFAULT_STROKE_COLOR,
	);
	const document = createDefaultDocument(PREVIEW_DOCUMENT_ID);
	const [layer] = listLayers(document.layerNodes);
	layer.elementIds = [path.id];
	document.objects[path.id] = path;

	if (options.textureFile) {
		document.resources = createNullProtoRecord({
			[options.textureFile.uid]: {
				...options.textureFile,
				bin: new Uint8Array(options.textureFile.bin),
			},
		});
	}

	const size = readStoredBrushSize(options.brushSettings) ?? 0;
	const bleedRatio = readStoredWetBleedRatio(options.brushSettings);
	const wetBleed = bleedRatio > 0 ? size * (0.5 + bleedRatio) : 0;
	const pathBounds = expandBounds(
		calculateElementBounds(path),
		Math.max(size * 0.75, wetBleed, 8),
	);
	const scale = Math.min(
		options.width / pathBounds.width,
		options.height / pathBounds.height,
	);

	return {
		document,
		pathId: path.id,
		bounds: {
			centerX: (pathBounds.minX + pathBounds.maxX) / 2,
			centerY: (pathBounds.minY + pathBounds.maxY) / 2,
			width: pathBounds.width,
			height: pathBounds.height,
		},
		scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
		backgroundColor: options.backgroundColor ?? DEFAULT_BACKGROUND_COLOR,
	};
}

function createBrushStrokePreviewPath(
	segments: PathSegment[],
	brushSettings: BrushSettings | BrushSettings,
	strokeColor: Color,
): Path {
	return {
		type: "path",
		id: PREVIEW_PATH_ID,
		transform: createIdentityTransform(),
		opacity: 1,
		blendMode: "normal",
		segments,
		filters: [
			{
				processor: "stroke",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						strokeColor: { type: "solid", color: strokeColor },
						brushSettings: deepClone(brushSettings),
					},
				},
			} as StrokeAppearance,
		],
	};
}
