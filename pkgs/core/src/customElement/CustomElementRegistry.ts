import type {
	CustomElementContext,
	CustomElementInstance,
	CustomElementPictureRequest,
	CustomElementPictures,
} from "../renderer/CustomElementInstance";
import type { ResolvedExternalSource } from "../renderer/ExternalSourceProvider";
import type { AnyArtObject, CustomElement } from "../schema";
import type { CustomElementDefinition } from "./defineCustomElement";
import type { ToolClass } from "./defineTool";

/** The custom elements that one `Paplico` knows, and what `setup` made of them. */
export class CustomElementRegistry implements CustomElementPictures {
	private readonly entries = new Map<
		string,
		{
			definition: CustomElementDefinition<unknown>;
			instance: CustomElementInstance<unknown>;
			unsubscribe: (() => void) | undefined;
		}
	>();
	/** The type of every element that an instance may keep something for. */
	private readonly shownTypes = new Map<string, string>();

	/**
	 * @param onPictureChange Called when an instance has new pictures.
	 * @param onElementReleased Called when an element is neither in the document
	 *   nor shown by a tool any more.
	 */
	public constructor(
		private readonly onPictureChange: (customType: string) => void,
		private readonly onElementReleased: (
			customType: string,
			elementId: string,
		) => void,
	) {}

	/** Register `definition` in place of an earlier one of the same type. */
	public register(definition: CustomElementDefinition<unknown>): void {
		this.unregister(definition.type);
		const instance = definition.setup();
		this.entries.set(definition.type, {
			definition,
			instance,
			unsubscribe: instance.subscribe?.(() =>
				this.onPictureChange(definition.type),
			),
		});
	}

	/** Returns whether a definition was registered for `customType`. */
	public unregister(customType: string): boolean {
		const entry = this.entries.get(customType);
		if (!entry) return false;
		this.entries.delete(customType);
		for (const [elementId, shownType] of this.shownTypes) {
			if (shownType === customType) this.shownTypes.delete(elementId);
		}
		entry.unsubscribe?.();
		entry.instance.destroy?.();
		return true;
	}

	public getTool(customType: string): ToolClass | undefined {
		return this.entries.get(customType)?.definition.tool;
	}

	public resolve(
		request: CustomElementPictureRequest,
	): ResolvedExternalSource | null {
		const drawable = this.findDrawable(request);
		return drawable && drawable.instance.resolve(drawable.context);
	}

	public async prepareForExport(
		request: CustomElementPictureRequest,
	): Promise<void> {
		const drawable = this.findDrawable(request);
		await drawable?.instance.prepareForExport?.(drawable.context);
	}

	/** Free what is kept for the elements that are neither in `objects` nor the
	 *  editor view that a tool shows. */
	public releaseMissingElements(
		objects: Readonly<Record<string, AnyArtObject>>,
		editorView: CustomElement | undefined,
	): void {
		for (const [elementId, customType] of this.shownTypes) {
			if (objects[elementId]?.type === "custom") continue;
			if (elementId === editorView?.id) continue;
			this.shownTypes.delete(elementId);
			this.entries.get(customType)?.instance.releaseElement?.(elementId);
			this.onElementReleased(customType, elementId);
		}
	}

	public destroy(): void {
		for (const customType of [...this.entries.keys()]) {
			this.unregister(customType);
		}
	}

	/** The data may come from a file or a peer, so it is checked before an
	 *  instance sees it. */
	private findDrawable(request: CustomElementPictureRequest): {
		instance: CustomElementInstance<unknown>;
		context: CustomElementContext<unknown>;
	} | null {
		const { id, customType, data } = request.element;
		const entry = this.entries.get(customType);
		if (!entry) return null;
		const parsed = entry.definition.parseData(data);
		if (parsed === null) return null;
		this.shownTypes.set(id, customType);
		return { instance: entry.instance, context: { ...request, data: parsed } };
	}
}
