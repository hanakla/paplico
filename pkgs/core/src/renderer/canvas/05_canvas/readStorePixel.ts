import type { BoundingBox, RawRGBA } from "../../../schema";
import { getBytesPerTexel } from "../00_gpu/TexturePool";

/**
 * Read the premultiplied color of a store texture at a world point, with values
 * above white cut off. Null when the texture does not cover the point, when it
 * has another format than a canvas, or when the device was lost.
 */
export async function readStorePixel(
	device: GPUDevice,
	texture: GPUTexture,
	storeBounds: BoundingBox,
	worldX: number,
	worldY: number,
): Promise<RawRGBA | null> {
	const { minX, maxY, width, height } = storeBounds;
	const x = Math.floor(((worldX - minX) / width) * texture.width);
	// The top row of the texture shows the highest y of the world.
	const y = Math.floor(((maxY - worldY) / height) * texture.height);
	if (x < 0 || y < 0 || x >= texture.width || y >= texture.height) return null;

	// WebKit throws from a lost device's create* methods and rejects the map,
	// and then there is no pixel to report.
	try {
		const readBuffer = device.createBuffer({
			label: "Store Pixel Readback",
			size: getBytesPerTexel(texture.format),
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		try {
			const encoder = device.createCommandEncoder({
				label: "Store Pixel Readback Encoder",
			});
			encoder.copyTextureToBuffer(
				{ texture, origin: { x, y } },
				{ buffer: readBuffer },
				{ width: 1, height: 1 },
			);
			device.queue.submit([encoder.finish()]);
			await readBuffer.mapAsync(GPUMapMode.READ);
			return decodeTexel(texture.format, readBuffer.getMappedRange());
		} finally {
			readBuffer.destroy();
		}
	} catch {
		return null;
	}
}

function decodeTexel(
	format: GPUTextureFormat,
	texel: ArrayBuffer,
): RawRGBA | null {
	if (format === "rgba16float") {
		const [r, g, b, a] = [...new Float16Array(texel)].map((channel) =>
			Math.min(1, Math.max(0, channel)),
		);
		return { r, g, b, a };
	}
	if (format !== "bgra8unorm" && format !== "rgba8unorm") return null;
	const bytes = new Uint8Array(texel);
	const [r, b] =
		format === "bgra8unorm" ? [bytes[2], bytes[0]] : [bytes[0], bytes[2]];
	return { r: r / 255, g: bytes[1] / 255, b: b / 255, a: bytes[3] / 255 };
}
