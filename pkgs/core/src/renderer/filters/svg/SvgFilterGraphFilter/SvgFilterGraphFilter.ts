import type { Appearance } from "../../../../schema";
import {
	defineFilter,
	type SubFilter,
	type SubFilterRegistry,
} from "../../shared/defineFilter";
import { p } from "../../shared/filterParams";
import {
	needsSourceGraphic,
	type SvgFilterInput,
	type SvgFilterInput2Params,
	svgInputNodeRef,
} from "../svgFilterInput";

/** One primitive inside an `svg:filter` graph. */
export interface SvgFilterNode {
	id: string;
	/** A registered `svg:*` primitive processor. */
	processor: string;
	params: Record<string, unknown>;
	/** A disabled node passes its "previous" input through; undefined = enabled. */
	enabled?: boolean;
}

export function isSvgFilterNodeEnabled(node: SvgFilterNode): boolean {
	return node.enabled !== false;
}

/**
 * feFilter as a whole: a directed graph of SVG primitives whose nodes read
 * "previous", the chain input, or any earlier node through `ref:<id>`. The
 * last node is the graph's output.
 *
 * It runs the nodes in order through the filters that serve the standalone
 * `svg:*` processors. A node's output stays alive only until its last reader
 * has run; its texture then goes back for a later node, so the graph needs as
 * many textures as it has simultaneously live results.
 */
export const svgFilterGraphFilter = defineFilter({
	abi: 1,
	id: "svg:filter",
	params: {
		nodes: p.custom<SvgFilterNode[]>({
			createDefault: () => [],
			interpolate: "keep",
		}),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	// `getDetailDensity` is left out even for a graph that ends in a blur. The
	// nodes before it may change the result, not only its sharpness, on a coarser
	// input.
	getReads: ({ nodes }) => ({
		sourceGraphic: nodes.some(
			(node) =>
				isSvgFilterNodeEnabled(node) &&
				needsSourceGraphic(node.params as Partial<SvgFilterInput2Params>),
		),
	}),
	getExpansionWorldMargin: ({ nodes }, { bounds }, registry) =>
		measureLongestPath(
			nodes,
			(node) =>
				getPrimitive(registry, node)?.getExpansionWorldMargin(
					node.params,
					bounds,
				) ?? 0,
		),
	/** A dangling reference reads the previous result on the GPU, and an
	 *  unknown primitive copies it. */
	getMaxSampleWorldDistance: ({ nodes }, bounds, registry) =>
		measureLongestPath(
			nodes,
			(node) =>
				getPrimitive(registry, node)?.getMaxSampleWorldDistance(
					node.params,
					bounds,
				) ?? "copies-previous",
		),
	onNormalizeParams: ({ nodes }, _fallback, registry) => ({
		nodes: updateNodeParams(nodes, registry, (primitive, params) =>
			primitive.normalizeParams(params),
		),
	}),
	onScaleParams: ({ nodes }, scale, _fallback, registry) => ({
		nodes: updateNodeParams(nodes, registry, (primitive, params) =>
			primitive.scaleParams(params, scale),
		),
	}),
	onAdjustColors: ({ nodes }, adjustColor, _fallback, registry) => ({
		nodes: updateNodeParams(nodes, registry, (primitive, params) =>
			primitive.adjustColors(params, adjustColor),
		),
	}),
	setup: () => ({
		initialize: () => {},
		postProcess(io, { nodes }) {
			const copy = (from: GPUTexture, to: GPUTexture) =>
				io.commandEncoder.copyTextureToTexture(
					{ texture: from },
					{ texture: to },
					io.frame.sourceSize,
				);
			if (nodes.length === 0) {
				copy(io.source, io.target);
				return;
			}

			const lastUse = lastUseIndices(nodes);
			const nodeOutputs = new Map<string, GPUTexture>();
			let previous = io.source;
			for (const [index, node] of nodes.entries()) {
				const isLast = index === nodes.length - 1;
				if (!isSvgFilterNodeEnabled(node)) {
					// A disabled node forwards its input: references to it read the
					// same texture, and as the graph's last node it copies through.
					nodeOutputs.set(node.id, previous);
					if (isLast) copy(previous, io.target);
					continue;
				}
				const output = isLast
					? io.target
					: io.acquireScratchTexture("SVG Filter Graph Node");
				const ran =
					isPrimitive(node.processor) &&
					io.runSubFilter(node.processor, node.params, {
						input: previous,
						output,
						namedInputs: nodeOutputs,
					});
				// An unknown primitive passes its input through so the rest of the
				// graph keeps rendering.
				if (!ran) copy(previous, output);
				nodeOutputs.set(node.id, output);
				previous = output;
				// Results nobody reads after this node are free for a later one.
				for (const [id, last] of lastUse) {
					const texture = nodeOutputs.get(id);
					if (last === index && texture) io.releaseScratchTexture(texture);
				}
			}
		},
	}),
});

export interface SvgFilterGraphParams {
	nodes: SvgFilterNode[];
}
export interface SvgFilterGraphFilter extends Appearance<SvgFilterGraphParams> {
	processor: "svg:filter";
}

/** Whether a node may run `processor`. A graph holds no graph. */
function isPrimitive(processor: string): boolean {
	return processor.startsWith("svg:") && processor !== "svg:filter";
}

function getPrimitive(
	registry: SubFilterRegistry,
	{ processor }: SvgFilterNode,
): SubFilter | undefined {
	return isPrimitive(processor) ? registry.getFilter(processor) : undefined;
}

/** Replace the parameters of the nodes whose filter is registered. */
function updateNodeParams(
	nodes: readonly SvgFilterNode[],
	registry: SubFilterRegistry,
	update: (primitive: SubFilter, params: SvgFilterNode["params"]) => unknown,
): SvgFilterNode[] {
	return nodes.map((node) => {
		const primitive = getPrimitive(registry, node);
		return primitive
			? {
					...node,
					params: update(primitive, node.params) as SvgFilterNode["params"],
				}
			: node;
	});
}

/**
 * Longest sum of `measure` over the paths that lead to the last node. Paint and
 * reads travel along the dependency edges, so summing every node would also
 * count branches that never feed each other.
 */
function measureLongestPath(
	nodes: readonly SvgFilterNode[],
	measure: (node: SvgFilterNode) => number | "copies-previous",
): number {
	const reach = new Map<string, number>();
	let previous = 0;
	for (const node of nodes) {
		const own = isSvgFilterNodeEnabled(node)
			? measure(node)
			: "copies-previous";
		if (own !== "copies-previous") {
			const inputs = nodeInputs(node).map((input) => {
				if (input === "previous") return previous;
				const ref = svgInputNodeRef(input);
				return ref === null ? 0 : (reach.get(ref) ?? previous);
			});
			previous = own + Math.max(0, ...inputs);
		}
		reach.set(node.id, previous);
	}
	return previous;
}

/** The declared inputs of a node; primitives without `in` read nothing. */
function nodeInputs(node: SvgFilterNode): SvgFilterInput[] {
	const { in: input, in2 } = node.params as Partial<SvgFilterInput2Params>;
	return [input, in2].filter((value): value is SvgFilterInput => !!value);
}

/**
 * Index of the last node that reads each enabled node's result. Every node
 * counts as a reader of the one before it, since a dangling `ref:` falls back
 * to that result inside the primitive. A disabled node has no texture of its
 * own, so reads of it count against the enabled node it forwards.
 */
function lastUseIndices(nodes: SvgFilterNode[]): Map<string, number> {
	// The enabled node whose texture each node id resolves to.
	const producer = new Map<string, string>();
	let latest: string | null = null;
	for (const node of nodes) {
		if (isSvgFilterNodeEnabled(node)) latest = node.id;
		if (latest !== null) producer.set(node.id, latest);
	}
	const lastUse = new Map<string, number>();
	const read = (id: string | undefined, index: number) => {
		const owner = id === undefined ? undefined : producer.get(id);
		if (owner !== undefined) lastUse.set(owner, index);
	};
	for (const [index, node] of nodes.entries()) {
		if (isSvgFilterNodeEnabled(node)) lastUse.set(node.id, index);
		read(nodes[index - 1]?.id, index);
		for (const input of nodeInputs(node)) {
			read(svgInputNodeRef(input) ?? undefined, index);
		}
	}
	return lastUse;
}
