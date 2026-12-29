// biome-ignore-all assist/source/organizeImports: hand managed
export { registerForHotReload } from "./dev-hmr";
export { Paplico, type PaplicoOptions, type PublicUIState } from "./Paplico";
export { createRendererState } from "./renderer/rendererState";
export type {
	AdjustColorSession,
	MeshWarpFromShapeFailure,
	PaplicoCommands,
} from "./PaplicoCommands";
export type { PaplicoSelection } from "./PaplicoSelection";
export type {
	DocumentEvaluationPatch,
	DocumentEvaluator,
	DocumentEvaluatorHandle,
	ElementMutationContext,
	ElementMutationInterceptor,
	TransientElementEntry,
} from "./document/DocumentEvaluatorStack";
export type {
	ExternalPixelSource,
	ExternalSourceProvider,
	ExternalSourceResolveContext,
	ResolvedExternalSource,
} from "./renderer/ExternalSourceProvider";
export type {
	DocumentPointerInput,
	DocumentPointerPhase,
	DocumentPointerSample,
} from "./ui/DocumentPointerDispatcher";
export {
	defaultShortcutCommands,
	formatKeySpec,
	IS_MAC,
	type Keybinding,
	type KeySpec,
	type ShortcutCommand,
	type ShortcutsConfig,
} from "./PaplicoShortcuts";

// Errors
export type { PaplicoErrorCode } from "./errors";
export { isPaplicoError, PaplicoError } from "./errors";

// Render output targets
export type {
	RenderOutputRegion,
	RenderOutputTarget,
} from "./renderer/RenderOutputTarget";
