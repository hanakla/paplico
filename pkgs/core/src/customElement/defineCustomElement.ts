import type { CustomElementInstance } from "../renderer/CustomElementInstance";
import type { ToolClass } from "./defineTool";

export interface CustomElementDefinition<T> {
	/** `CustomElement.customType` and the name of the tool. It contains a `/`. */
	readonly type: `${string}/${string}`;
	/** Checks `CustomElement.data`. The element draws nothing when it is null. */
	parseData(data: unknown): T | null;
	/** The tool that a double click on the element opens. */
	readonly tool?: ToolClass;
	/** Called once per `Paplico` that the definition is registered in. */
	setup(): CustomElementInstance<T>;
}

/** Declare a custom element. Its data is typed after `parseData`. */
export function defineCustomElement<T>(
	definition: CustomElementDefinition<T>,
): CustomElementDefinition<T> {
	// The names of the engine's own tools contain no slash.
	if (!definition.type.includes("/")) {
		throw new TypeError(
			`The type of a custom element must contain a "/": ${definition.type}`,
		);
	}
	return definition;
}
