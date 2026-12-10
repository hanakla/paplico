import {
	createKeyRequest,
	unwrapSessionSecret,
	wrapSessionSecret,
} from "./keyExchange";

const secret = { roomId: "room-a", encodedKey: "key-a" };

describe("keyExchange", () => {
	it("should hand the secret to the device that asked", async () => {
		const request = await createKeyRequest();
		const answer = await wrapSessionSecret(request.publicKey, secret);

		expect(
			await unwrapSessionSecret(
				request.privateKey,
				answer.publicKey,
				answer.wrapped,
			),
		).toEqual(secret);
	});

	it("should not put the secret in what crosses the lobby", async () => {
		const request = await createKeyRequest();
		const answer = await wrapSessionSecret(request.publicKey, secret);

		const crossed = atob(answer.wrapped) + answer.wrapped + answer.publicKey;
		expect(crossed).not.toContain("room-a");
		expect(crossed).not.toContain("key-a");
	});

	it("should return null to a device the answer was not wrapped for", async () => {
		const request = await createKeyRequest();
		const other = await createKeyRequest();
		const answer = await wrapSessionSecret(request.publicKey, secret);

		expect(
			await unwrapSessionSecret(
				other.privateKey,
				answer.publicKey,
				answer.wrapped,
			),
		).toBeNull();
	});

	it("should return null when the wrapped secret was tampered with", async () => {
		const request = await createKeyRequest();
		const answer = await wrapSessionSecret(request.publicKey, secret);
		const flipped = answer.wrapped.startsWith("A") ? "B" : "A";

		expect(
			await unwrapSessionSecret(
				request.privateKey,
				answer.publicKey,
				flipped + answer.wrapped.slice(1),
			),
		).toBeNull();
	});

	it("should return null when the public key is not a key", async () => {
		const request = await createKeyRequest();
		const answer = await wrapSessionSecret(request.publicKey, secret);

		expect(
			await unwrapSessionSecret(request.privateKey, "nonsense", answer.wrapped),
		).toBeNull();
	});
});
