/**
 * E2EEFontLoader - the fonts installed on this device, plus those of the
 * device hosting the encrypted room this one is in
 *
 * Outside a room it is LocalFontsLoader. In a room, a font that is not
 * installed here is asked of the host, which hands over only the fonts its
 * document is set in. Those are drawn with but never listed: the font list
 * shows what this device has.
 */

import type { FontFile } from "@paplico/core/typography";
import { LocalFontsLoader } from "@paplico/core/typography";

/** Where a font this device lacks comes from while it is in a room. */
type RoomFontSource = {
	/** Resolves to null when the font cannot be had. Never rejects. */
	requestFont(fontId: string): Promise<FontFile | null>;
};

export class E2EEFontLoader extends LocalFontsLoader {
	private roomFontSource: RoomFontSource | null = null;

	/** Set while this device is a guest in a room, and cleared when it leaves. */
	public setRoomFontSource(source: RoomFontSource | null): void {
		this.roomFontSource = source;
	}

	protected async fetchFont(fontId: string): Promise<FontFile> {
		try {
			return await super.fetchFont(fontId);
		} catch (error) {
			// Not installed here, or this device cannot read its fonts at all,
			// as a browser without the Local Font Access API cannot.
			const file = await this.roomFontSource?.requestFont(fontId);
			if (file) return file;
			throw error;
		}
	}
}
