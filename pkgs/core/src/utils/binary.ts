/**
 * Encode bytes as base64. Chunked so large payloads do not blow the
 * argument-spread call-stack limit of String.fromCharCode.
 */
export function uint8ToBase64(bytes: Uint8Array): string {
	if (typeof bytes.toBase64 === "function") {
		return bytes.toBase64();
	}

	const chunkSize = 0x8000;
	const parts: string[] = [];
	for (let i = 0; i < bytes.length; i += chunkSize) {
		parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
	}
	return btoa(parts.join(""));
}

/**
 * Decode a base64 string into bytes, using the native engine decoder when
 * available so large clipboard payloads avoid per-byte JS string loops.
 */
export function base64ToUint8(base64: string): Uint8Array {
	if (typeof Uint8Array.fromBase64 === "function") {
		return Uint8Array.fromBase64(base64);
	}

	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}
