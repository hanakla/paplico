import type { OperatorNode, SyntaxName, SyntaxOperand } from "./syntax";

/**
 * A gradient mesh as the file describes it: a grid of points, each with a
 * color and a handle toward each neighbor along the grid lines.
 */
export interface AiMesh {
	/** Points along the first grid index. */
	columns: number;
	/** Points along the second grid index. */
	rows: number;
	/** The grid points by `column * rows + row`. Absent for a point no patch uses. */
	points: Map<number, AiMeshPoint>;
	/** The patches, each by its four corners' grid points counterclockwise. */
	patches: number[][];
	/**
	 * Whether the point colors are known. A mesh in named inks without a CMYK
	 * stand-in for each gives only its shape.
	 */
	isColored: boolean;
}

interface AiMeshPoint {
	x: number;
	y: number;
	/** Color components by their count: 1 gray, 3 RGB, 4 CMYK. A point in named inks gives the CMYK they stand for. */
	components: number[];
	opacity: number;
	/** The handle toward each neighbor, by the neighbor's grid point index. */
	handles: Map<number, { x: number; y: number }>;
}

/** Numbers of a node after its color: opacity, point, and two handles with a flag each. */
const NODE_TAIL = 9;

/** Color components a node carries in each color space. */
const COMPONENTS: Record<string, number> = {
	DeviceGray: 1,
	DeviceRGB: 3,
	DeviceCMYK: 4,
};

/**
 * Reads a gradient mesh from the `X#` entries written between `/Mesh X!`
 * and `/End X!`.
 *
 * Each patch lists its four corners counterclockwise, starting at its own
 * grid point and going along the first grid index. A corner carries its
 * color, its opacity, its point, then its handle toward the next corner and
 * its handle toward the previous one.
 */
export class AiMeshReader {
	private size: [number, number] | undefined;
	private colorSpace = "DeviceRGB";
	/** How many inks a color space of named inks has. */
	private inkCount: number | undefined;
	/** The CMYK each named ink stands for, in the order the inks are listed. */
	private readonly inkColors: number[][] = [];
	private patch: { column: number; row: number; nodes: number[][] } | undefined;
	private readonly points = new Map<number, AiMeshPoint>();
	private readonly patches: AiMesh["patches"] = [];

	/** Reads one entry: its value, if it has one, then the name of what it sets. */
	public read({ operator, operands }: OperatorNode): void {
		if (operator !== "X#") return;
		const key = operands.at(-1);
		if (!isName(key)) return;
		const value = operands.length > 1 ? operands[0] : undefined;
		const numbers = Array.isArray(value) ? numbersIn(value) : [];

		switch (key.name) {
			// The size counts patches, one fewer than grid points along each index.
			case "Size":
				if (!this.size && numbers.every((n) => Number.isInteger(n) && n > 0)) {
					this.size = [numbers[0] + 1, numbers[1] + 1];
				}
				break;
			case "CS":
				if (isName(value)) this.colorSpace = value.name;
				else if (Array.isArray(value)) this.readInks(value);
				break;
			case "P":
				this.patch = { column: numbers[0], row: numbers[1], nodes: [] };
				break;
			case "N":
				this.patch?.nodes.push(numbers);
				break;
			case "E":
				this.endPatch();
				break;
		}
	}

	/** The mesh read, or undefined when the entries did not describe one. */
	public result(): AiMesh | undefined {
		if (!this.size) return undefined;
		const [columns, rows] = this.size;
		// A mesh lists every patch of its grid.
		if (this.patches.length !== (columns - 1) * (rows - 1)) return undefined;
		return {
			columns,
			rows,
			points: this.points,
			patches: this.patches,
			isColored: !this.inkCount || this.inkColors.length === this.inkCount,
		};
	}

	/**
	 * Reads a color space of named inks: each ink as the CMYK it stands for
	 * and its name, then how many inks there are.
	 */
	private readInks(space: SyntaxOperand[]): void {
		for (const ink of space) {
			if (Array.isArray(ink)) this.inkColors.push(numbersIn(ink).slice(0, 4));
		}
		const count = space.find((each) => typeof each === "number");
		if (typeof count === "number") this.inkCount = count;
	}

	/**
	 * The CMYK of a point in named inks: each ink's CMYK by the tint of it.
	 * A point lists its tints in the reverse of the order the inks are listed.
	 */
	private processComponents(tints: number[]): number[] {
		const cmyk = [0, 0, 0, 0];
		for (const [i, tint] of tints.toReversed().entries()) {
			for (const [channel, value] of (this.inkColors[i] ?? []).entries()) {
				cmyk[channel] = Math.min(1, cmyk[channel] + value * tint);
			}
		}
		return cmyk;
	}

	private endPatch(): void {
		const patch = this.patch;
		this.patch = undefined;
		if (!this.size || !patch || patch.nodes.length !== 4) return;
		const { column, row, nodes } = patch;
		const rows = this.size[1];
		const corners = [
			column * rows + row,
			(column + 1) * rows + row,
			(column + 1) * rows + row + 1,
			column * rows + row + 1,
		];
		const components = this.inkCount ?? COMPONENTS[this.colorSpace] ?? 3;

		if (nodes.some((node) => node.length !== components + NODE_TAIL)) return;
		for (const [k, node] of nodes.entries()) {
			const [x, y, nextX, nextY, , previousX, previousY] = node.slice(
				components + 1,
			);
			let point = this.points.get(corners[k]);
			if (!point) {
				point = {
					x,
					y,
					components: this.inkCount
						? this.processComponents(node.slice(0, components))
						: node.slice(0, components),
					opacity: node[components],
					handles: new Map(),
				};
				this.points.set(corners[k], point);
			}
			point.handles.set(corners[(k + 1) % 4], { x: nextX, y: nextY });
			point.handles.set(corners[(k + 3) % 4], { x: previousX, y: previousY });
		}
		this.patches.push(corners);
	}
}

function isName(operand: SyntaxOperand | undefined): operand is SyntaxName {
	return typeof operand === "object" && !Array.isArray(operand);
}

function numbersIn(array: SyntaxOperand[]): number[] {
	return array.filter((each) => typeof each === "number");
}
