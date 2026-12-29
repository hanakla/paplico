import { Scene3DTool } from "@paplico/ext-scene3d";
import { useSyncExternalStore } from "react";
import { proxy, subscribe, useSnapshot } from "valtio";
import { usePaplico } from "@/contexts/PaplicoContext";

const NO_TOOL_STATE = proxy({ selectedNodeId: null, editorCamera: null });

/** The 3D tool while it is in use, or null. */
export function useScene3DTool(): Scene3DTool | null {
	const { tools } = usePaplico();
	// The engine makes the tool after `currentTool` has changed, so the instance
	// itself is followed. The engine subscribed first and has made it by then.
	const tool = useSyncExternalStore(
		(onChange) => subscribe(tools.state, onChange),
		() => tools.getCurrentTool(),
		() => null,
	);
	return tool instanceof Scene3DTool ? tool : null;
}

/** The node selected inside the edited 3D scene, or null. */
export function useSelectedScene3DNodeId(): string | null {
	return useSnapshot(useScene3DTool()?.state ?? NO_TOOL_STATE).selectedNodeId;
}
