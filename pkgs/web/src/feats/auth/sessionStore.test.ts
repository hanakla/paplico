import {
	clearAuthTokens,
	getAccessToken,
	getFreshAccessToken,
	getRefreshToken,
	storeAuthTokens,
} from "./sessionStore";

describe("getFreshAccessToken", () => {
	const fetchMock = vi.fn<typeof fetch>();

	beforeEach(() => {
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: {
				request: (_name: string, callback: () => Promise<unknown>) =>
					callback(),
			},
		});
	});

	afterEach(() => {
		clearAuthTokens();
		vi.unstubAllGlobals();
	});

	it("should return the stored token without a request while it is far from expiry", async () => {
		const token = jwtExpiringIn(3600);
		storeAuthTokens(token, "refresh-1");

		expect(await getFreshAccessToken()).toBe(token);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("should renew an expired token and store both new tokens", async () => {
		const renewed = jwtExpiringIn(3600);
		storeAuthTokens(jwtExpiringIn(-10), "refresh-1");
		fetchMock.mockResolvedValue(
			Response.json({ access_token: renewed, refresh_token: "refresh-2" }),
		);

		expect(await getFreshAccessToken()).toBe(renewed);
		expect(getAccessToken()).toBe(renewed);
		expect(getRefreshToken()).toBe("refresh-2");

		const [url, init] = fetchMock.mock.calls[0];
		expect(String(url)).toContain("/api/auth/refresh");
		expect(JSON.parse(String(init?.body))).toEqual({
			refresh_token: "refresh-1",
		});
	});

	it("should renew a token that expires within the next few minutes", async () => {
		const renewed = jwtExpiringIn(3600);
		storeAuthTokens(jwtExpiringIn(60), "refresh-1");
		fetchMock.mockResolvedValue(
			Response.json({ access_token: renewed, refresh_token: "refresh-2" }),
		);

		expect(await getFreshAccessToken()).toBe(renewed);
	});

	it("should drop the session when the refresh token is rejected", async () => {
		storeAuthTokens(jwtExpiringIn(-10), "refresh-1");
		fetchMock.mockResolvedValue(
			Response.json({ error: "Invalid Refresh Token" }, { status: 401 }),
		);

		expect(await getFreshAccessToken()).toBeNull();
		expect(getAccessToken()).toBeNull();
		expect(getRefreshToken()).toBeNull();
	});

	it("should keep the session when the refresh request fails to reach the server", async () => {
		const expired = jwtExpiringIn(-10);
		storeAuthTokens(expired, "refresh-1");
		fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

		expect(await getFreshAccessToken()).toBeNull();
		expect(getAccessToken()).toBe(expired);
		expect(getRefreshToken()).toBe("refresh-1");
	});

	it("should keep the session when the server answers with an error", async () => {
		const token = jwtExpiringIn(60);
		storeAuthTokens(token, "refresh-1");
		fetchMock.mockResolvedValue(Response.json({}, { status: 502 }));

		expect(await getFreshAccessToken()).toBe(token);
		expect(getRefreshToken()).toBe("refresh-1");
	});

	it("should stay signed out when the user signs out while a renewal is in flight", async () => {
		storeAuthTokens(jwtExpiringIn(-10), "refresh-1");
		const response = Promise.withResolvers<Response>();
		fetchMock.mockReturnValue(response.promise);

		const pending = getFreshAccessToken();
		clearAuthTokens();
		response.resolve(
			Response.json({
				access_token: jwtExpiringIn(3600),
				refresh_token: "refresh-2",
			}),
		);

		expect(await pending).toBeNull();
		expect(getAccessToken()).toBeNull();
		expect(getRefreshToken()).toBeNull();
	});

	it("should renew without the cross-tab lock where the browser has none", async () => {
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: undefined,
		});
		const renewed = jwtExpiringIn(3600);
		storeAuthTokens(jwtExpiringIn(-10), "refresh-1");
		fetchMock.mockResolvedValue(
			Response.json({ access_token: renewed, refresh_token: "refresh-2" }),
		);

		expect(await getFreshAccessToken()).toBe(renewed);
	});

	it("should return null for an expired token stored without a refresh token", async () => {
		storeAuthTokens(jwtExpiringIn(-10), null);

		expect(await getFreshAccessToken()).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

function jwtExpiringIn(seconds: number): string {
	const payload = btoa(
		JSON.stringify({ sub: "user-1", exp: Date.now() / 1000 + seconds }),
	);
	return `header.${payload}.signature`;
}
