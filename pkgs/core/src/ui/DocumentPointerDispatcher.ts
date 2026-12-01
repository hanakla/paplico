import type { Viewport } from "../schema";
import type { PointerEventData, Tool } from "../tools/Tool";
import { worldToScreen } from "../utils/geometry/space/coordinates";

/** One input sample positioned on the document rather than on a screen. */
export interface DocumentPointerSample {
	/** World-space position. */
	x: number;
	y: number;
	/** 0.0~1.0, handed to the tool as is (the pressure curve is not applied). */
	pressure: number;
	/** -90~90 degrees. */
	tiltX: number;
	tiltY: number;
	/** Pen barrel rotation, 0-359 degrees. */
	twist: number;
	/** On the performance.now() clock of the thread Paplico runs on. */
	timeStamp: number;
}

export interface DocumentPointerInput {
	pointerType: PointerEventData["pointerType"];
	/**
	 * Oldest first. A move hands all of them to the tool as one batch; down
	 * and up use the last one. Like a DOM pointerup, the up sample marks where
	 * the stroke was released, and the pen does not add it to the stroke, so
	 * the last positions go in a move before the up.
	 */
	samples: readonly DocumentPointerSample[];
	/**
	 * Screen px one world unit is seen at by the user drawing. Drawing tools
	 * scale their fitting tolerance by it. Read at down and kept for the stroke.
	 * Defaults to 1.
	 */
	zoom?: number;
}

export type DocumentPointerPhase = "down" | "move" | "up";

/** Tools whose strokes read nothing but the positions and the viewport passed with them. */
const STROKE_TOOLS = new Set(["pen", "eraser"]);

interface DocumentPointerDispatcherCallbacks {
	getTool: () => Tool | null;
	isDrawing: () => boolean;
	setDrawing: (drawing: boolean) => void;
	requestRender: () => void;
}

/**
 * Feeds strokes from outside the DOM (e.g. a 3D view projecting onto a
 * texture) to the drawing tools. Tools take screen positions plus the
 * viewport they were seen through, so each stroke gets its own viewport
 * centered on where it starts and the world positions are projected through it.
 */
export class DocumentPointerDispatcher {
	private stroke: { tool: Tool; viewport: Viewport } | null = null;

	public constructor(
		private readonly callbacks: DocumentPointerDispatcherCallbacks,
	) {}

	/** Returns false when the input was not handed to a tool. */
	public dispatch(
		phase: DocumentPointerPhase,
		input: DocumentPointerInput,
	): boolean {
		if (phase === "down") return this.down(input);

		const stroke = this.stroke;
		if (!stroke) return false;

		const last = input.samples.at(-1);
		if (!last) return false;
		const event = toPointerEventData(
			input,
			last,
			stroke.viewport,
			phase === "move",
		);

		if (phase === "move") {
			stroke.tool.onPointerMove(event, stroke.viewport, 0, 0);
		} else {
			this.end();
			stroke.tool.onPointerUp(event, stroke.viewport, 0, 0);
		}
		this.callbacks.requestRender();
		return true;
	}

	/** Drop the stroke in progress without committing it. */
	public cancel(): void {
		if (!this.stroke) return;
		this.stroke.tool.onCancel();
		this.end();
		this.callbacks.requestRender();
	}

	private down(input: DocumentPointerInput): boolean {
		const tool = this.callbacks.getTool();
		const sample = input.samples.at(-1);
		if (
			!tool ||
			!sample ||
			!STROKE_TOOLS.has(tool.name) ||
			this.callbacks.isDrawing()
		) {
			return false;
		}

		const viewport: Viewport = {
			x: sample.x,
			y: sample.y,
			zoom: input.zoom ?? 1,
			rotation: 0,
		};
		const event = toPointerEventData(input, sample, viewport, false);

		this.stroke = { tool, viewport };
		this.callbacks.setDrawing(true);
		tool.onPointerDown(event, viewport, 0, 0);
		this.callbacks.requestRender();
		return true;
	}

	private end(): void {
		this.stroke = null;
		this.callbacks.setDrawing(false);
	}
}

/**
 * The tool event for the samples, positioned on a zero-sized screen whose
 * center is the viewport center. `last` is the newest sample of `input`.
 */
function toPointerEventData(
	input: DocumentPointerInput,
	last: DocumentPointerSample,
	viewport: Viewport,
	withCoalesced: boolean,
): PointerEventData {
	const toScreen = (sample: DocumentPointerSample) => ({
		...sample,
		...worldToScreen(sample.x, sample.y, viewport, 0, 0),
	});
	const lastOnScreen = toScreen(last);

	return {
		x: lastOnScreen.x,
		y: lastOnScreen.y,
		pressure: last.pressure,
		tiltX: last.tiltX,
		tiltY: last.tiltY,
		twist: last.twist,
		pointerType: input.pointerType,
		button: 0,
		contactWidth: 1,
		contactHeight: 1,
		shiftKey: false,
		ctrlKey: false,
		altKey: false,
		metaKey: false,
		timeStamp: last.timeStamp,
		offCanvas: true,
		...(withCoalesced ? { coalesced: input.samples.map(toScreen) } : {}),
	};
}
