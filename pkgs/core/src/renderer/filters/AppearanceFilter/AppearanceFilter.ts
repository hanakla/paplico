import type { Filter } from "../../../schema";
import type { Filter2DHandler } from "../../canvas/02_primitives/FilterRenderer";

/**
 * Handler for the appearance processors (fill, stroke, content). The element
 * renderer draws them itself; registering a handler lets these processors
 * declare what they support, like every other filter.
 */
export class AppearanceFilterHandler implements Filter2DHandler {
	public readonly usableAsSubFilter = false;

	public async initialize(): Promise<void> {
		/* no-op: the element renderer draws appearances */
	}

	public onScaleFilter(filter: Filter): Filter {
		return filter;
	}

	public getExpansionMargin(): number {
		return 0;
	}

	/** Drawn by the element renderer, never on a backdrop. */
	public getBackdropFootprint(): number {
		return 0;
	}

	public getDetailDensity(): number {
		return Number.POSITIVE_INFINITY;
	}
}
