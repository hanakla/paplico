import type { Tool } from "../tools/Tool";
import type { ToolContext } from "../tools/ToolContext";

export type ToolClass<T extends Tool = Tool> = new (context: ToolContext) => T;

/**
 * Declare a tool. The result is a class whose instances hold what `setup`
 * returns, so `instanceof` tells them from other tools. A getter in the
 * returned object keeps the value it had when the tool was created.
 */
export function defineTool<T extends Omit<Tool, "name">>(definition: {
	name: string;
	setup(context: ToolContext): T;
}): ToolClass<T & Tool> {
	return class {
		public readonly name = definition.name;

		public constructor(context: ToolContext) {
			Object.assign(this, definition.setup(context));
		}
	} as unknown as ToolClass<T & Tool>;
}
