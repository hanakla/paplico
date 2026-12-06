import { Shapes, SquareDashed } from "lucide-react";
import { useSnapshot } from "valtio";
import { ToggleGroup } from "@/components/ToggleGroup";
import { Tooltip } from "@/components/Tooltip";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";

/**
 * Switches what the skew tool shears around: the whole selection as one, or
 * each object around its own centre.
 */
export function SkewPivotToggle() {
	const t = useTranslation();
	const { tools } = usePaplico();
	const pivot = useSnapshot(tools.state).skewPivot;

	const handleValueChange = useEventCallback((value: string[]) => {
		const next = value[0];
		if (next === "selection" || next === "each") {
			tools.setSkewPivot(next);
		}
	});

	return (
		<ToggleGroup.Root value={[pivot]} onValueChange={handleValueChange}>
			<Tooltip content={t("contextActions.skewPivotSelection")} side="bottom">
				<ToggleGroup.Item value="selection">
					<SquareDashed size={16} />
				</ToggleGroup.Item>
			</Tooltip>
			<Tooltip content={t("contextActions.skewPivotEach")} side="bottom">
				<ToggleGroup.Item value="each">
					<Shapes size={16} />
				</ToggleGroup.Item>
			</Tooltip>
		</ToggleGroup.Root>
	);
}
