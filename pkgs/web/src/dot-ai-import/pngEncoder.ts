import { compressDeflate } from "@paplico/core/io";

/**
 * Encodes straight-alpha RGBA pixels into the bytes of a PNG file.
 *
 * Written by hand instead of going through a canvas: a canvas premultiplies
 * alpha, which rounds the color of translucent pixels, and exists only where
 * there is a DOM or an OffscreenCanvas.
 */
export async function encodePng(
	rgba: Uint8ClampedArray<ArrayBuffer>,
	width: number,
	height: number,
): Promise<Uint8Array<ArrayBuffer>> {
	const header = new DataView(new ArrayBuffer(13));
	header.setUint32(0, width);
	header.setUint32(4, height);
	header.setUint8(8, 8);
	header.setUint8(9, COLOR_TYPE_RGBA);

	const pixels = await compressDeflate(filterRows(rgba, width, height));

	const chunks = [
		chunk("IHDR", new Uint8Array(header.buffer)),
		chunk("IDAT", pixels),
		chunk("IEND", new Uint8Array(0)),
	];
	const png = new Uint8Array(
		SIGNATURE.length + chunks.reduce((sum, c) => sum + c.length, 0),
	);
	png.set(SIGNATURE);
	let offset = SIGNATURE.length;
	for (const part of chunks) {
		png.set(part, offset);
		offset += part.length;
	}
	return png;
}

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const COLOR_TYPE_RGBA = 6;
const BYTES_PER_PIXEL = 4;

/** Row filter that stores each byte as its difference from the pixel to the left. */
const FILTER_SUB = 1;

const CRC_TABLE = Uint32Array.from(Array(256).keys(), (index) => {
	let value = index;
	for (let bit = 0; bit < 8; bit++) {
		value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
	}
	return value;
});

/**
 * Lays the pixels out as PNG scanlines, each led by its filter type. The sub
 * filter turns flat areas and smooth ramps into runs the compressor shrinks
 * well, at the cost of one pass over the pixels.
 */
function filterRows(
	rgba: Uint8ClampedArray<ArrayBuffer>,
	width: number,
	height: number,
): Uint8Array<ArrayBuffer> {
	const rowLength = width * BYTES_PER_PIXEL;
	const rows = new Uint8Array((rowLength + 1) * height);
	for (let y = 0; y < height; y++) {
		const from = y * rowLength;
		const to = y * (rowLength + 1);
		rows[to] = FILTER_SUB;
		for (let x = 0; x < rowLength; x++) {
			const left = x < BYTES_PER_PIXEL ? 0 : rgba[from + x - BYTES_PER_PIXEL];
			rows[to + 1 + x] = rgba[from + x] - left;
		}
	}
	return rows;
}

/** Wraps `data` as a PNG chunk: length, type, data, then the CRC of type and data. */
function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(new TextEncoder().encode(type), 4);
	out.set(data, 8);

	let crc = 0xffff_ffff;
	for (let i = 4; i < 8 + data.length; i++) {
		crc = CRC_TABLE[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
	}
	view.setUint32(8 + data.length, ~crc >>> 0);
	return out;
}
