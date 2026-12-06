import { describe, expect, it } from "vitest";
import { readCmykProfile } from "./colorProfile";
import { PdfFile } from "./parse/pdfFile";
import { buildTestPdf, streamBody, type TestPdfObject } from "./parse/testPdf";

describe("readCmykProfile", () => {
	it("should read the CMYK profile of the output intent", async () => {
		const profile = await read([
			{ objectNumber: 1, body: ["<</Type/Catalog/OutputIntents[2 0 R]>>"] },
			{ objectNumber: 2, body: ["<</S/GTS_PDFX/DestOutputProfile 3 0 R>>"] },
			{ objectNumber: 3, body: streamBody(iccHeader("CMYK")) },
		]);

		expect(profile).toEqual(iccHeader("CMYK"));
	});

	it("should read the CMYK profile a color space of the page names", async () => {
		const profile = await read([
			{ objectNumber: 1, body: ["<</Type/Catalog/Pages 2 0 R>>"] },
			{ objectNumber: 2, body: ["<</Type/Pages/Kids[3 0 R]/Count 1>>"] },
			{
				objectNumber: 3,
				body: [
					"<</Type/Page/Group<</S/Transparency/CS[/ICCBased 4 0 R]>>",
					"/Resources<</ColorSpace<</CS0 5 0 R>>>>>>",
				],
			},
			{ objectNumber: 4, body: streamBody(iccHeader("RGB ")) },
			{ objectNumber: 5, body: ["[/ICCBased 6 0 R]"] },
			{ objectNumber: 6, body: streamBody(iccHeader("CMYK")) },
		]);

		// The group's profile is RGB, so the resource's CMYK one is taken.
		expect(profile).toEqual(iccHeader("CMYK"));
	});

	it("should find none in a file whose colors are device CMYK", async () => {
		const profile = await read([
			{ objectNumber: 1, body: ["<</Type/Catalog/Pages 2 0 R>>"] },
			{ objectNumber: 2, body: ["<</Type/Pages/Kids[3 0 R]/Count 1>>"] },
			{
				objectNumber: 3,
				body: ["<</Type/Page/Resources<</ColorSpace<</CS0 4 0 R>>>>>>"],
			},
			{ objectNumber: 4, body: ["[/DeviceN[/Cyan]/DeviceCMYK 5 0 R]"] },
		]);

		expect(profile).toBeUndefined();
	});
});

async function read(objects: TestPdfObject[]) {
	const file = buildTestPdf(objects, "/Root 1 0 R");
	return readCmykProfile(await PdfFile.open(new Blob([file])));
}

/** The first bytes of an ICC profile, with the data color space at offset 16. */
function iccHeader(colorSpace: string): Uint8Array {
	const header = new Uint8Array(40);
	header.set(new TextEncoder().encode(colorSpace), 16);
	header.set(new TextEncoder().encode("acsp"), 36);
	return header;
}
