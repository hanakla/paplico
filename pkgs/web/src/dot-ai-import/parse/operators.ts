import type { OperatorNode, SyntaxOperand } from "./syntax";

/** A value an operator takes: a number, a string or an array of numbers. */
export type Operand = number | string | number[];

export interface Operation {
	operator: string;
	operands: Operand[];
	/** The last `/Name` written before the operator, without its slash. */
	name?: string;
}

/**
 * The operation an operator node of the syntax tree performs. Names are kept
 * apart as `name`, the last one written, and an array keeps its numbers.
 */
export function operationOf({ operator, operands }: OperatorNode): Operation {
	const values: Operand[] = [];
	let name: string | undefined;
	for (const operand of operands) {
		if (typeof operand === "number" || typeof operand === "string") {
			values.push(operand);
		} else if (Array.isArray(operand)) {
			values.push(numbersIn(operand));
		} else {
			name = operand.name;
		}
	}
	return { operator, operands: values, name };
}

export function numbersOf(operands: Operand[]): number[] {
	return operands.filter((operand) => typeof operand === "number");
}

export function stringOf(operands: Operand[]): string | undefined {
	return operands.find((operand) => typeof operand === "string");
}

function numbersIn(array: SyntaxOperand[]): number[] {
	return array.filter((operand) => typeof operand === "number");
}
