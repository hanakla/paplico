import type { serializeDocument } from "@paplico/core/io";
import type { SerializeRequest, SerializeResult } from "./serializeWorker";

// Kept between saves, because the document is saved every minute and a new
// worker would load the writer's modules each time.
let worker: Worker | null = null;
let lastRequestId = 0;
const pendingRequests = new Map<number, PromiseWithResolvers<Blob>>();

/**
 * Writes a document as papf on a worker, so encoding and compressing a large
 * one does not stall the page. Posting copies the document before this
 * returns, so edits made while the worker runs are left out.
 */
export const serializeDocumentOnWorker: typeof serializeDocument = (
	...args
) => {
	worker ??= startWorker();
	const id = ++lastRequestId;
	const request: SerializeRequest = { id, args };
	worker.postMessage(request);

	const pending = Promise.withResolvers<Blob>();
	pendingRequests.set(id, pending);
	return pending.promise;
};

function startWorker(): Worker {
	const started = new Worker(new URL("./serializeWorker.ts", import.meta.url), {
		type: "module",
	});
	started.onmessage = ({ data }: MessageEvent<SerializeResult>) => {
		const pending = pendingRequests.get(data.id);
		pendingRequests.delete(data.id);
		if ("error" in data) pending?.reject(new Error(data.error));
		else pending?.resolve(data.papf);
	};
	// Neither event names the request it belongs to, so every save still
	// waiting fails, and the next one starts a new worker.
	const failPendingRequests = (message: string) => {
		started.terminate();
		worker = null;
		for (const pending of pendingRequests.values()) {
			pending.reject(new Error(message));
		}
		pendingRequests.clear();
	};
	// A worker that fails to load reports no message.
	started.onerror = (event) =>
		failPendingRequests(event.message || "The document worker failed");
	started.onmessageerror = () =>
		failPendingRequests("The document worker's answer could not be read");
	return started;
}
