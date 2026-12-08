import { BoxSelect, LassoSelect } from "lucide-react";
import { memo } from "react";
import { useSnapshot } from "valtio";
import { Checkbox } from "@/components/Checkbox";
import { ToggleGroup } from "@/components/ToggleGroup";
import { usePaplico } from "@/contexts/PaplicoContext";
import { appConfig } from "@/hooks/useAppConfig";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";

export const SelectToolControls = memo(function SelectToolControls() {
	const t = useTranslation();
	const { tools } = usePaplico();
	const toolSnap = useSnapshot(tools.state);

	const selectionMode = toolSnap.selectSelectionMode;

	const handleSelectionModeChange = useEventCallback((value: string[]) => {
		if (value.length > 0) {
			const mode = value[0] as "lasso" | "rectangle";
			tools.setSelectSelectionMode(mode);
			appConfig.selectSelectionMode = mode;
		}
	});

	const handleCurrentLayerOnlyChange = useEventCallback((checked: boolean) => {
		tools.setSelectCurrentLayerOnly(checked);
		appConfig.selectCurrentLayerOnly = checked;
	});

	return (
		<div className="flex flex-col gap-2 w-full">
			<div className="flex flex-col gap-1">
				<span className="type-label text-muted-foreground">
					{t("actionsPanel.pathEditSelectionMode")}
				</span>
				<ToggleGroup.Root
					value={[selectionMode]}
					onValueChange={handleSelectionModeChange}
				>
					<ToggleGroup.Item
						value="rectangle"
						className="h-5 w-auto px-1.5 type-value gap-0.5"
					>
						<BoxSelect size={12} />
						{t("actionsPanel.pathEditRectangle")}
					</ToggleGroup.Item>
					<ToggleGroup.Item
						value="lasso"
						className="h-5 w-auto px-1.5 type-value gap-0.5"
					>
						<LassoSelect size={12} />
						{t("actionsPanel.pathEditLasso")}
					</ToggleGroup.Item>
				</ToggleGroup.Root>
			</div>
			<span className="flex items-center gap-2 text-muted-foreground type-label">
				<Checkbox
					id="select-current-layer-only"
					checked={toolSnap.selectCurrentLayerOnly}
					onCheckedChange={(v) => handleCurrentLayerOnlyChange(!!v)}
				/>
				<label htmlFor="select-current-layer-only" className="cursor-pointer">
					{t("actionsPanel.selectCurrentLayerOnly")}
				</label>
			</span>
		</div>
	);
});
