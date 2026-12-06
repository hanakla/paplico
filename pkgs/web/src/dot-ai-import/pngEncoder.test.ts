import { describe, expect, it } from "vitest";
import { encodePng } from "./pngEncoder";

describe("encodePng", () => {
	it("should write a PNG whose pixel data decodes back to the input", async () => {
		// Two rows of two pixels, translucent ones included.
		const rgba = Uint8ClampedArray.of(
			...[255, 0, 0, 255, 0, 255, 0, 128],
			...[10, 20, 30, 0, 250, 240, 230, 1],
		);

		const png = await encodePng(rgba, 2, 2);
		const view = new DataView(png.buffer);

		expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
		expect(text(png, 12, 16)).toBe("IHDR");
		expect([view.getUint32(16), view.getUint32(20)]).toEqual([2, 2]);
		expect([png[24], png[25]]).toEqual([8, 6]);
		// CRC-32 of "IEND", which every PNG ends with.
		expect(view.getUint32(png.length - 4)).toBe(0xae42_6082);

		const dataLength = view.getUint32(33);
		expect(text(png, 37, 41)).toBe("IDAT");
		const rows = await inflate(png.subarray(41, 41 + dataLength));
		expect(unfilter(rows, 2, 2)).toEqual([...rgba]);
	});
});

function text(bytes: Uint8Array, start: number, end: number): string {
	return new TextDecoder().decode(bytes.subarray(start, end));
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(
		await new Response(
			new Blob([bytes as BlobPart])
				.stream()
				.pipeThrough(new DecompressionStream("deflate")),
		).arrayBuffer(),
	);
}

/** Reverses the sub filter of each scanline. */
function unfilter(rows: Uint8Array, width: number, height: number): number[] {
	const rowLength = width * 4;
	const out: number[] = [];
	for (let y = 0; y < height; y++) {
		const row = rows.subarray(y * (rowLength + 1), (y + 1) * (rowLength + 1));
		expect(row[0]).toBe(1);
		for (let x = 0; x < rowLength; x++) {
			const left = x < 4 ? 0 : out[y * rowLength + x - 4];
			out.push((row[1 + x] + left) & 0xff);
		}
	}
	return out;
}
