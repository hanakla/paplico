/** An object of a test PDF: its number and the bytes between `obj` and `endobj`. */
export interface TestPdfObject {
	objectNumber: number;
	body: (string | Uint8Array)[];
}

/**
 * Builds a PDF with a classic cross-reference table around the given
 * objects, for tests of the readers of the PDF an .ai file is.
 */
export function buildTestPdf(
	objects: TestPdfObject[],
	trailer = "",
): Uint8Array<ArrayBuffer> {
	const parts = [text("%PDF-1.6\n")];
	const offsets = new Map<number, number>();
	let size = parts[0].length;
	for (const { objectNumber, body } of objects) {
		offsets.set(objectNumber, size);
		const object = concatBytes([
			text(`${objectNumber} 0 obj\n`),
			...body.map((part) => (typeof part === "string" ? text(part) : part)),
			text("\nendobj\n"),
		]);
		parts.push(object);
		size += object.length;
	}

	const count = Math.max(...offsets.keys()) + 1;
	const entries = [...Array(count).keys()].map((objectNumber) => {
		const offset = offsets.get(objectNumber);
		return offset === undefined
			? "0000000000 65535 f\r\n"
			: `${String(offset).padStart(10, "0")} 00000 n\r\n`;
	});
	parts.push(
		text(
			`xref\n0 ${count}\n${entries.join("")}trailer\n<</Size ${count}${trailer}>>\nstartxref\n${size}\n%%EOF\n`,
		),
	);
	return concatBytes(parts);
}

/** The body of a stream object holding `content`. */
export function streamBody(content: Uint8Array): (string | Uint8Array)[] {
	return [`<</Length ${content.length}>>stream\n`, content, "\nendstream"];
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

function text(source: string): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(source);
}
