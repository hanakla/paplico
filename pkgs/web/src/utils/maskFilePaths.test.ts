import { maskFilePaths, maskFilePathsDeep } from "./maskFilePaths";

describe("maskFilePaths", () => {
	it("should mask a path with spaces and non-ASCII names and keep the cause", () => {
		expect(
			maskFilePaths(
				"failed to open file at path: /Users/someone/Library/CloudStorage/GoogleDrive-someone@example.com/マイドライブ/My Comics/20250923_題名#8/原稿_8話.papf with error: Operation timed out (os error 60)",
			),
		).toBe(
			"failed to open file at path: <path> with error: Operation timed out (os error 60)",
		);
	});

	it("should mask a file name that has several dots", () => {
		expect(
			maskFilePaths("cannot read /home/someone/a b/draft.v2.papf: denied"),
		).toBe("cannot read <path>: denied");
	});

	it("should mask a path without an extension", () => {
		expect(maskFilePaths("no such directory /Volumes/Disk/work")).toBe(
			"no such directory <path>",
		);
	});

	it("should mask a Windows path", () => {
		expect(
			maskFilePaths(
				"failed: C:\\Users\\someone\\My Documents\\art.papf (os error 5)",
			),
		).toBe("failed: <path> (os error 5)");
	});

	it("should mask a Windows network path", () => {
		expect(
			maskFilePaths("failed: \\\\nas\\share\\My Comics\\art.papf (os error 5)"),
		).toBe("failed: <path> (os error 5)");
	});

	it("should mask a file URL", () => {
		expect(maskFilePaths("load file:///Users/someone/art.papf failed")).toBe(
			"load <path> failed",
		);
	});

	it("should mask the path on every line", () => {
		expect(
			maskFilePaths("open /Users/someone/a.papf\nsave /Users/someone/b.papf"),
		).toBe("open <path>\nsave <path>");
	});

	it("should keep web URLs and bundled script locations", () => {
		const text =
			"at app:///_next/static/chunks/abc.js:3:17362 from https://example.com/home/docs/page.html";

		expect(maskFilePaths(text)).toBe(text);
	});
});

describe("maskFilePathsDeep", () => {
	it("should mask the strings nested in objects and arrays and keep other values", () => {
		expect(
			maskFilePathsDeep({
				message: "open /Users/someone/a.papf",
				level: 3,
				exception: { values: [{ value: "read /Users/someone/b.papf" }, null] },
			}),
		).toEqual({
			message: "open <path>",
			level: 3,
			exception: { values: [{ value: "read <path>" }, null] },
		});
	});
});
