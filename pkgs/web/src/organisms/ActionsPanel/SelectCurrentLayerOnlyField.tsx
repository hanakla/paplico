import { memo, useId } from "react";
import { useSnapshot } from "valtio";
import { Checkbox } from "@/components/Checkbox";
import { usePaplico } from "@/contexts/PaplicoContext";
import { appConfig } from "@/hooks/useAppConfig";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";

export const SelectCurrentLayerOnlyField = memo(
	function SelectCurrentLayerOnlyField() {
		const id = useId();
		const t = useTranslation();
		const { tools } = usePaplico();
		const toolSnap = useSnapshot(tools.state);

		const handleChange = useEventCallback((checked: boolean) => {
			tools.setSelectCurrentLayerOnly(checked);
			appConfig.selectCurrentLayerOnly = checked;
		});

		return (
			<span className="flex items-center gap-2 text-muted-foreground type-label">
				<Checkbox
					id={id}
					checked={toolSnap.selectCurrentLayerOnly}
					onCheckedChange={(v) => handleChange(!!v)}
				/>
				<label htmlFor={id} className="cursor-pointer">
					{t("actionsPanel.selectCurrentLayerOnly")}
				</label>
			</span>
		);
	},
);
