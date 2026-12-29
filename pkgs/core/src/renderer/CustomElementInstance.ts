import type {
	CustomElement,
	CustomElementSharedData,
	DocumentResource,
} from "../schema";
import type { ResolvedExternalSource } from "./ExternalSourceProvider";

export interface CustomElementContext<T> {
	/** The element as it is drawn now, with the preview of a running edit. */
	readonly element: CustomElement;
	/** `element.data` after `parseData`. */
	readonly data: T;
	/** Texels per world unit that the document asks for. */
	readonly rasterScale: number;
	/** Files of the document. */
	readonly resources: Readonly<Record<string, DocumentResource>>;
	/** The shared data that `element.sharedDataId` names. */
	readonly sharedData: CustomElementSharedData | null;
	/** The device that draws the document. A returned `GPUTexture` is made on it. */
	readonly device: GPUDevice;
}

/** Draws the elements of one custom type for one `Paplico`. */
export interface CustomElementInstance<T> {
	/**
	 * Returns the current picture. Called while a frame is drawn. The picture is
	 * stretched over the rect of the element, and null draws nothing. A side
	 * past `GPUDevice.limits.maxTextureDimension2D` draws nothing either.
	 */
	resolve(ctx: CustomElementContext<T>): ResolvedExternalSource | null;
	/** Calls `listener` when a picture changed without a document change. */
	subscribe?(listener: () => void): () => void;
	/** Awaited before an export draws the element. */
	prepareForExport?(ctx: CustomElementContext<T>): Promise<void>;
	/** Frees what is kept for an element that left the document. */
	releaseElement?(elementId: string): void;
	/** Frees everything that `setup` and the calls after it created. */
	destroy?(): void;
}

/** What the renderer knows about an element that it needs the picture of. */
export type CustomElementPictureRequest = Omit<
	CustomElementContext<unknown>,
	"data"
>;

/** Where the renderer gets the pictures of custom elements. */
export interface CustomElementPictures {
	/** Null when no definition is registered or it does not accept the data. */
	resolve(request: CustomElementPictureRequest): ResolvedExternalSource | null;
	prepareForExport(request: CustomElementPictureRequest): Promise<void>;
}
