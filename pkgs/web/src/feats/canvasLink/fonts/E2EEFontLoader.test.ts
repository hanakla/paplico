import * as fs from "node:fs";
import * as path from "node:path";
import type { FontFile, LocalFontBackend } from "@paplico/core/typography";
import { E2EEFontLoader } from "./E2EEFontLoader";

const POST_SCRIPT_NAME = "NotoSansJP-VariableFont_wght";

describe("E2EEFontLoader", () => {
	it("should load a font the host hands over when it is not installed here", async () => {
		const loader = new E2EEFontLoader(createBackend({ supported: true }));
		loader.setRoomFontSource({ requestFont: async () => hostFontFile() });

		const font = await loader.loadFont(POST_SCRIPT_NAME);

		expect(font?.metadata.postScriptName).toBe(POST_SCRIPT_NAME);
		expect(font?.metadata.loaderId).toBe("local");
	});

	it("should ask the host when this device cannot read its fonts at all", async () => {
		const loader = new E2EEFontLoader(createBackend({ supported: false }));
		loader.setRoomFontSource({ requestFont: async () => hostFontFile() });

		const font = await loader.loadFont(POST_SCRIPT_NAME);

		expect(font?.metadata.postScriptName).toBe(POST_SCRIPT_NAME);
	});

	it("should reject a font that is neither installed nor handed over", async () => {
		const loader = new E2EEFontLoader(createBackend({ supported: true }));
		loader.setRoomFontSource({ requestFont: async () => null });

		await expect(loader.loadFont(POST_SCRIPT_NAME)).rejects.toThrow(
			/Font not found/,
		);
	});

	it("should not ask anyone outside a room", async () => {
		const requestFont = vi.fn(async () => hostFontFile());
		const loader = new E2EEFontLoader(createBackend({ supported: true }));
		loader.setRoomFontSource({ requestFont });
		loader.setRoomFontSource(null);

		await expect(loader.loadFont(POST_SCRIPT_NAME)).rejects.toThrow(
			/Font not found/,
		);
		expect(requestFont).not.toHaveBeenCalled();
	});

	it("should not list a font the host handed over", async () => {
		const loader = new E2EEFontLoader(createBackend({ supported: true }));
		loader.setRoomFontSource({ requestFont: async () => hostFontFile() });
		await loader.loadFont(POST_SCRIPT_NAME);

		expect(await loader.queryFonts()).toEqual([]);
	});
});

/** A device with no fonts installed. */
function createBackend({
	supported,
}: {
	supported: boolean;
}): LocalFontBackend {
	return {
		isSupported: () => supported,
		queryFonts: async () => [],
		queryFontsByPostScriptNames: async () => [],
		onFontsChanged: () => () => {},
	};
}

function hostFontFile(): FontFile {
	const bytes = Uint8Array.from(
		fs.readFileSync(
			path.resolve(
				__dirname,
				"../../../../public/assets/fonts/NotoSansJP-VariableFont_wght.ttf",
			),
		),
	);
	return {
		data: bytes.buffer,
		metadata: {
			family: "Noto Sans JP",
			fullName: "Noto Sans JP Thin",
			postScriptName: POST_SCRIPT_NAME,
			style: "Thin",
			weight: 100,
		},
		cssFamily: POST_SCRIPT_NAME,
	};
}
