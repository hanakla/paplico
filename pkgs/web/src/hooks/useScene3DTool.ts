import { Scene3DTool } from "@paplico/ext-scene3d";
import { proxy, useSnapshot } from "valtio";
import { usePaplico } from "@/contexts/PaplicoContext";

const NO_TOOL_STATE = proxy({ selectedNodeId: null, editorCamera: null });

/** The 3D tool while it edits a scene, or null. */
export function useScene3DTool(): Scene3DTool | null {
	const paplico = usePaplico();
	const { isolatedEdit } = useSnapshot(paplico.uiState);
	const tool = isolatedEdit && paplico.tools.getCurrentTool();
	return tool instanceof Scene3DTool ? tool : null;
}

/** The node selected inside the edited 3D scene, or null. */
export function useSelectedScene3DNodeId(): string | null {
	return useSnapshot(useScene3DTool()?.state ?? NO_TOOL_STATE).selectedNodeId;
}
