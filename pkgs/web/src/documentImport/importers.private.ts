import type { DocumentImporter } from "./index";

export const documentImporters: DocumentImporter[] = [
	{
		extensions: [".ai"],
		convert: async (file, fonts, resolvePlacedImage) =>
			(await import("@/dot-ai-import")).convertAiToDocument(
				file,
				fonts,
				resolvePlacedImage,
			),
	},
];
