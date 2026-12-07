import { serializeDocument } from "@paplico/core/io";

/** A document to write, with the id its answer comes back under. */
export interface SerializeRequest {
	id: number;
	args: Parameters<typeof serializeDocument>;
}

/** What the worker answers a request with, under the request's id. */
export type SerializeResult =
	| { id: number; papf: Blob }
	| { id: number; error: string };

addEventListener(
	"message",
	async ({ data: { id, args } }: MessageEvent<SerializeRequest>) => {
		let result: SerializeResult;
		try {
			result = { id, papf: await serializeDocument(...args) };
		} catch (error) {
			result = {
				id,
				error: error instanceof Error ? error.message : String(error),
			};
		}
		postMessage(result);
	},
);
