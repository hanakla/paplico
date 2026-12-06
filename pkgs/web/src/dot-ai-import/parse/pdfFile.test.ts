import { describe, expect, it } from "vitest";
import { PdfFile } from "./pdfFile";
import { buildTestPdf } from "./testPdf";

describe("PdfFile.open", () => {
	it("should fail on a cross-reference table that points back at itself", async () => {
		const objects = [{ objectNumber: 1, body: ["<<>>"] }];
		const tableAt = /startxref\n(\d+)/.exec(
			new TextDecoder().decode(buildTestPdf(objects)),
		)?.[1];
		const file = buildTestPdf(objects, ` /Prev ${tableAt}`);

		await expect(PdfFile.open(new Blob([file]))).rejects.toThrow(
			"point back at each other",
		);
	});

	it("should fail on a cross-reference table that claims more entries than the file holds", async () => {
		const file = new TextEncoder().encode(
			"%PDF-1.6\nxref\n0 4000000000\ntrailer\n<<>>\nstartxref\n9\n%%EOF\n",
		);

		await expect(PdfFile.open(new Blob([file]))).rejects.toThrow(
			"runs past the file",
		);
	});
});
