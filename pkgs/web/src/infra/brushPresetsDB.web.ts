import { migrateBrushSettingsToV2 } from "@paplico/migrations";
import Dexie, { type EntityTable } from "dexie";
import {
	type BrushPresetsRepo,
	type PersistedBrushPreset,
	snapshotPersistedBrushPreset,
} from "@/repos/brushPresets";

class BrushPresetsDB extends Dexie {
	public brushPresets!: EntityTable<PersistedBrushPreset, "uid">;

	public constructor() {
		super("paplico-brush-presets");
		this.version(1).stores({
			brushPresets: "uid, updatedAt, createdAt, name, textureHash",
		});
		// Records written before brush v2 are converted once here, so reads
		// never see the old shape.
		this.version(2)
			.stores({
				brushPresets: "uid, updatedAt, createdAt, name, textureHash",
			})
			.upgrade((tx) =>
				tx
					.table<PersistedBrushPreset, "uid">("brushPresets")
					.toCollection()
					.modify((preset) => {
						preset.defaultSettings = migrateBrushSettingsToV2(
							preset.defaultSettings,
						);
					}),
			);
	}
}

export const brushPresetsDB = new BrushPresetsDB();

export const webBrushPresetsRepo: BrushPresetsRepo = {
	async list() {
		const presets = await brushPresetsDB.brushPresets
			.orderBy("updatedAt")
			.reverse()
			.toArray();
		return presets.map(snapshotPersistedBrushPreset);
	},

	async get(uid) {
		const preset = await brushPresetsDB.brushPresets.get(uid);
		return preset ? snapshotPersistedBrushPreset(preset) : null;
	},

	async save(preset) {
		await brushPresetsDB.brushPresets.put(snapshotPersistedBrushPreset(preset));
	},

	async rename(uid, name) {
		await brushPresetsDB.brushPresets.update(uid, {
			name,
			updatedAt: Date.now(),
		});
	},

	async delete(uid) {
		await brushPresetsDB.brushPresets.delete(uid);
	},
};
