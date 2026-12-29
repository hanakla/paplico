export {
	createLinearBezierEasing,
	insertBezierEasingNode,
	MIN_NODE_X_GAP,
	sanitizeBezierEasingNodes,
} from "./bezierEasing";
export {
	type CollectedColor,
	ColorAdjustStrategies,
	colorKey,
} from "./color";
export {
	getGradientFills,
	getGradientTargetFill,
	getTopFill,
	getTopStroke,
} from "./elementQuery";
export { createBrushTextureFile } from "./embeddedFile";
export { Emitter } from "./emitter";
export {
	calculateElementBounds,
	calculateLocalElementBounds,
	calculateRepeatSourceUnion,
} from "./geometry/elementBounds";
export {
	calculatePathBounds,
	calculateSegmentListBounds,
} from "./geometry/measure/pathBounds";
export {
	applyTransformToPoint,
	invertLinearMatrix,
	isTranslationOnly,
	type LinearMatrix2x2,
	linearMatrixToTransform,
	multiplyLinearMatrix,
	placeLocalPoint,
	transformLinearMatrix,
	worldToScreen,
} from "./geometry/space/coordinates";
export { sampleGradientColorAt } from "./gradientSampling";
export { type Brand, createNullProtoRecord, deepClone } from "./lang";
export { clamp } from "./math";
export {
	DEFAULT_PRESSURE_CURVE,
	evaluatePressureCurve,
	type PressureCurvePoint,
	sanitizePressureCurvePoints,
} from "./pressureCurve";
export {
	isInlineDirection,
	isPositiveCrossDirection,
	isPositiveInlineDirection,
	remapArrowToCursor,
} from "./writingMode";
