import { Encoder } from "cbor-x";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
	DocumentEvaluatorStack,
	TOOL_PREVIEW_EVALUATOR_PRIORITY,
	type TransientElementEntry,
} from "../document/DocumentEvaluatorStack";
import {
	createDefaultDocument,
	createDefaultLayerFolder,
	createIdentityTransform,
} from "../document/factory";
import type { AnyArtObject, Document, Path, PathSegment } from "../schema";
import {
	InMemoryCollaboration,
	InMemoryRoom,
} from "../testUtils/InMemoryCollaboration";
import {
	buildStrokeUpdatePacket,
	decodeLiveStrokePacket,
	encodeLiveStrokePacket,
	LiveStrokeSync,
} from "./liveStroke";

describe("LiveStrokeSync", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("should stream incremental live stroke updates across peers and preserve frozen segment references", () => {
		const room = new InMemoryRoom();
		const peerA = createPeerHarness(room);
		const peerB = createPeerHarness(room);

		const seg0 = makeSegment(0, 0, 10, 10, true);
		const seg1Draft = makeSegment(10, 10, 20, 15, false);
		const strokeStart = makeStrokePath(
			"stroke-1",
			[seg0, seg1Draft],
			[
				{ t: 0, side1: 4, side2: 4 },
				{ t: 1, side1: 6, side2: 6 },
			],
		);

		peerA.sync.updateLocalPreview(peerA.layerId, strokeStart);

		// Start packet is delivered immediately without waiting for the throttle timer
		const firstReceived = peerB.stack.getTransientElements().get("stroke-1");
		expect(firstReceived).toBeDefined();
		expect(firstReceived?.layerId).toBe(peerA.layerId);
		const firstReceivedSeg0 = (firstReceived?.element as Path).segments[0];
		expect(firstReceivedSeg0.end).toEqual({ x: 10, y: 10 });
		// Transient preview never leaks into evaluatedDoc.objects
		expect(
			peerB.stack.getEvaluatedDocument().objects["stroke-1"],
		).toBeUndefined();

		// Rapid updates within the throttle window coalesce into one incremental send
		const seg1Settled = makeSegment(10, 10, 22, 18, false);
		const seg2Tail = makeSegment(22, 18, 35, 30, false);
		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath(
				"stroke-1",
				[seg0, seg1Settled],
				[
					{ t: 0, side1: 4, side2: 4 },
					{ t: 1, side1: 7, side2: 7 },
				],
			),
		);
		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath(
				"stroke-1",
				[seg0, seg1Settled, seg2Tail],
				[
					{ t: 0, side1: 4, side2: 4 },
					{ t: 0.5, side1: 6, side2: 6 },
					{ t: 1, side1: 3, side2: 3 },
				],
			),
		);

		// Still holding the initial frame before throttle timer elapses
		expect(
			(peerB.stack.getTransientElements().get("stroke-1")?.element as Path)
				.segments,
		).toHaveLength(2);

		vi.advanceTimersByTime(50);

		const updatedPath = peerB.stack.getTransientElements().get("stroke-1")
			?.element as Path;
		expect(updatedPath.segments).toHaveLength(3);
		// Frozen prefix segment keeps referential identity on receiver for LiveDabAccumulator
		expect(updatedPath.segments[0]).toBe(firstReceivedSeg0);
		expect(updatedPath.segments[2].end).toEqual({ x: 35, y: 30 });
		expect(updatedPath.strokeWidths).toHaveLength(3);
		expect(updatedPath.strokeWidths?.[1].t).toBeCloseTo(0.5, 5);
		expect(updatedPath.strokeWidths?.[2].side1).toBeCloseTo(3, 5);

		room.destroy();
		peerA.sync.destroy();
		peerB.sync.destroy();
	});

	it("should transmit only changed tail segments and rescaled width suffixes in update packets", () => {
		const frozen = Array.from({ length: 50 }, (_, i) =>
			makeSegment(i * 5, 0, (i + 1) * 5, 2, i === 0),
		);
		const prevWidths = Array.from({ length: 50 }, (_, i) => ({
			t: i / 50,
			side1: 5,
			side2: 5,
		}));
		const nextWidths = [
			...prevWidths.map((w) => ({ ...w, t: w.t * (50 / 52) })),
			{ t: 51 / 52, side1: 4, side2: 4 },
			{ t: 1, side1: 2, side2: 2 },
		];
		const nextPath = makeStrokePath(
			"s-diff",
			[...frozen, makeSegment(250, 0, 260, 5, false)],
			nextWidths,
		);

		const packet = buildStrokeUpdatePacket(
			{
				id: "s-diff",
				layerId: "layer-1",
				segments: [...frozen, makeSegment(250, 0, 255, 1, false)],
				strokeWidths: prevWidths,
			},
			nextPath,
		);

		expect(packet.prefixKeep).toBe(50);
		expect(packet.segments).toHaveLength(1);
		expect(packet.widthPrefixKeep).toBe(50);
		expect(packet.strokeWidths).toHaveLength(2);
	});

	it("should hold committed preview seamlessly during Yjs sync grace and drop it atomically when Yjs delivers the object", () => {
		const room = new InMemoryRoom();
		const peerA = createPeerHarness(room);
		const peerB = createPeerHarness(room);

		const seg0 = makeSegment(0, 0, 40, 40, true);
		const committedPath = makeStrokePath("stroke-commit", [seg0]);
		peerA.sync.updateLocalPreview(peerA.layerId, committedPath);
		expect(peerB.stack.getTransientElements().has("stroke-commit")).toBe(true);

		// End(commit) arrives before the Yjs document update: preview remains visible (no 1-frame blink)
		peerA.sync.finishLocalPreview("commit");
		expect(peerB.stack.getTransientElements().has("stroke-commit")).toBe(true);

		// Yjs sync delivers the committed object -> transient entry drops in the same delta
		const notif = peerB.stack.applyAuthoringObjectsDelta({
			added: new Map<string, AnyArtObject>([["stroke-commit", committedPath]]),
			updated: new Map(),
			deleted: new Set(),
		});
		expect(notif.hasObjectChanges).toBe(true);
		expect(notif.transientChanged).toBe(true);
		expect(peerB.stack.getTransientElements().has("stroke-commit")).toBe(false);
		expect(
			peerB.stack.getEvaluatedDocument().objects["stroke-commit"],
		).toBeDefined();

		room.destroy();
		peerA.sync.destroy();
		peerB.sync.destroy();
	});

	it("should remove remote preview immediately on cancel, peer disconnect, or stale timeout", () => {
		const room = new InMemoryRoom();
		const peerA = createPeerHarness(room);
		const peerB = createPeerHarness(room);
		const peerC = createPeerHarness(room);

		// 1. Cancel removes immediately
		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath("s-cancel", [makeSegment(0, 0, 10, 10, true)]),
		);
		expect(peerB.stack.getTransientElements().has("s-cancel")).toBe(true);
		peerA.sync.finishLocalPreview("cancel");
		expect(peerB.stack.getTransientElements().has("s-cancel")).toBe(false);

		// 2. Peer disconnect removes that peer's in-progress stroke while keeping others
		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath("s-peerA", [makeSegment(0, 0, 10, 10, true)]),
		);
		peerC.sync.updateLocalPreview(
			peerC.layerId,
			makeStrokePath("s-peerC", [makeSegment(5, 5, 25, 25, true)]),
		);
		expect(peerB.stack.getTransientElements().size).toBe(2);

		peerC.collab.disconnect();
		expect(peerB.stack.getTransientElements().has("s-peerC")).toBe(false);
		expect(peerB.stack.getTransientElements().has("s-peerA")).toBe(true);

		// 3. Stale timeout cleans up abandoned stroke
		vi.advanceTimersByTime(11_000);
		expect(peerB.stack.getTransientElements().size).toBe(0);

		room.destroy();
		peerA.sync.destroy();
		peerB.sync.destroy();
		peerC.sync.destroy();
	});

	it("should compose multiple remote strokes alongside the local stroke preview without collision", () => {
		const room = new InMemoryRoom();
		const peerA = createPeerHarness(room);
		const peerB = createPeerHarness(room);

		let localPreview: Path | null = makeStrokePath("local-stroke", [
			makeSegment(100, 100, 120, 120, true),
		]);
		const localHandle = peerB.stack.addEvaluator({
			priority: TOOL_PREVIEW_EVALUATOR_PRIORITY,
			evaluate: (input) => {
				if (!localPreview || localPreview.id in input.objects) return null;
				return {
					transientElements: new Map<string, TransientElementEntry>([
						[
							localPreview.id,
							{ layerId: peerB.layerId, element: localPreview },
						],
					]),
				};
			},
		});

		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath("remote-stroke", [makeSegment(0, 0, 30, 30, true)]),
		);

		expect(peerB.stack.getTransientElements().size).toBe(2);
		expect(peerB.stack.getTransientElements().has("local-stroke")).toBe(true);
		expect(peerB.stack.getTransientElements().has("remote-stroke")).toBe(true);

		localPreview = null;
		localHandle.invalidate();
		expect(peerB.stack.getTransientElements().size).toBe(1);
		expect(peerB.stack.getTransientElements().has("remote-stroke")).toBe(true);

		room.destroy();
		peerA.sync.destroy();
		peerB.sync.destroy();
	});

	it("should block outbound live strokes from readonly peers and ignore malformed packets", () => {
		const room = new InMemoryRoom();
		const owner = createPeerHarness(room, { isOwner: true });
		const viewer = createPeerHarness(room, { roomReadonly: true });

		viewer.sync.updateLocalPreview(
			viewer.layerId,
			makeStrokePath("readonly-stroke", [makeSegment(0, 0, 10, 10, true)]),
		);
		expect(owner.stack.getTransientElements().size).toBe(0);

		// Malformed CBOR payload is safely rejected
		expect(
			decodeLiveStrokePacket(new Uint8Array([0xff, 0x00, 0x12])),
		).toBeNull();
		expect(
			decodeLiveStrokePacket(
				encodeLiveStrokePacket({
					t: "update",
					id: "",
					prefixKeep: -1,
					segments: [],
				}),
			),
		).toBeNull();

		room.destroy();
		owner.sync.destroy();
		viewer.sync.destroy();
	});

	it("should keep committed grace strokes visible when the same peer immediately starts a subsequent stroke", () => {
		const room = new InMemoryRoom();
		const peerA = createPeerHarness(room);
		const peerB = createPeerHarness(room);

		const stroke1 = makeStrokePath("stroke-fast-1", [
			makeSegment(0, 0, 10, 10, true),
		]);
		const stroke2 = makeStrokePath("stroke-fast-2", [
			makeSegment(20, 20, 30, 30, true),
		]);

		peerA.sync.updateLocalPreview(peerA.layerId, stroke1);
		peerA.sync.finishLocalPreview("commit");
		// Immediately begin stroke 2 before Yjs delivers stroke 1
		peerA.sync.updateLocalPreview(peerA.layerId, stroke2);

		expect(peerB.stack.getTransientElements().has("stroke-fast-1")).toBe(true);
		expect(peerB.stack.getTransientElements().has("stroke-fast-2")).toBe(true);

		// Once Yjs delivers stroke 1, only stroke 2 remains in transientElements
		peerB.stack.applyAuthoringObjectsDelta({
			added: new Map<string, AnyArtObject>([["stroke-fast-1", stroke1]]),
			updated: new Map(),
			deleted: new Set(),
		});
		expect(peerB.stack.getTransientElements().has("stroke-fast-1")).toBe(false);
		expect(peerB.stack.getTransientElements().has("stroke-fast-2")).toBe(true);

		room.destroy();
		peerA.sync.destroy();
		peerB.sync.destroy();
	});

	it("should hide remote strokes inside a hidden LayerFolder and recover after a pause longer than staleTimeoutMs", () => {
		const room = new InMemoryRoom();
		let hostReadonly = false;
		const peerA = createPeerHarness(room, {
			isReadonly: () => hostReadonly,
		});
		const peerB = createPeerHarness(room);

		// Wrap peerB's layer inside a hidden folder while keeping layer.visible = true
		const folder = createDefaultLayerFolder("folder-1", "Hidden Folder");
		folder.visible = false;
		const docWithHiddenFolder: Document = {
			...peerB.stack.getAuthoringDocument(),
			layerNodes: {
				...peerB.stack.getAuthoringDocument().layerNodes,
				[folder.id]: folder,
			},
			layerTree: [{ id: folder.id, children: [{ id: peerB.layerId }] }],
		};
		peerB.stack.setAuthoringDocument(docWithHiddenFolder);

		const seg0 = makeSegment(0, 0, 10, 10, true);
		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath("stroke-pause", [seg0]),
		);
		expect(peerB.stack.getTransientElements().size).toBe(0);

		// Show the folder, then let staleTimeoutMs (10s) expire while holding the pointer still
		peerB.stack.setAuthoringDocument({
			...docWithHiddenFolder,
			layerNodes: {
				...docWithHiddenFolder.layerNodes,
				[folder.id]: { ...folder, visible: true },
			},
		});
		expect(peerB.stack.getTransientElements().has("stroke-pause")).toBe(true);

		vi.advanceTimersByTime(11_000);
		expect(peerB.stack.getTransientElements().has("stroke-pause")).toBe(false);

		// Resuming movement re-sends a fresh start packet so peers recover
		const seg1 = makeSegment(10, 10, 25, 25, false);
		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath("stroke-pause", [seg0, seg1]),
		);
		const recovered = peerB.stack
			.getTransientElements()
			.get("stroke-pause")?.element;
		expect((recovered as Path | undefined)?.segments).toHaveLength(2);

		// Host readonly toggle blocks further outbound sends
		hostReadonly = true;
		peerA.sync.updateLocalPreview(
			peerA.layerId,
			makeStrokePath("stroke-readonly-host", [seg0]),
		);
		expect(peerB.stack.getTransientElements().has("stroke-readonly-host")).toBe(
			false,
		);

		room.destroy();
		peerA.sync.destroy();
		peerB.sync.destroy();
	});

	it("should reject crafted CBOR packets with non-binary segments or malformed style fields", () => {
		const rawCbor = new Encoder({ mapsAsObjects: true, useRecords: false });
		expect(
			decodeLiveStrokePacket(
				new Uint8Array(
					rawCbor.encode({
						t: "start",
						id: "bad-seg",
						layerId: "layer-1",
						style: {
							opacity: 1,
							blendMode: "normal",
							filters: [],
							transform: createIdentityTransform(),
						},
						segments: [null],
					}),
				),
			),
		).toBeNull();

		expect(
			decodeLiveStrokePacket(
				new Uint8Array(
					rawCbor.encode({
						t: "start",
						id: "bad-style",
						layerId: "layer-1",
						style: {
							opacity: 1,
							blendMode: "normal",
							filters: [null],
							transform: createIdentityTransform(),
						},
						segments: new Uint8Array(8),
					}),
				),
			),
		).toBeNull();
	});
});

function createPeerHarness(
	room: InMemoryRoom,
	options: {
		isOwner?: boolean;
		roomReadonly?: boolean;
		isReadonly?: () => boolean;
	} = {},
): {
	ydoc: Y.Doc;
	collab: InMemoryCollaboration;
	stack: DocumentEvaluatorStack;
	sync: LiveStrokeSync;
	layerId: string;
} {
	const baseDoc: Document = createDefaultDocument("shared-doc");
	const layerId = Object.keys(baseDoc.layerNodes)[0];
	const ydoc = new Y.Doc();
	const collab = new InMemoryCollaboration(ydoc, {
		room,
		isOwner: options.isOwner,
		roomReadonly: options.roomReadonly,
	});
	const stack = new DocumentEvaluatorStack(baseDoc);
	const sync = new LiveStrokeSync(collab, (ev) => stack.addEvaluator(ev), {
		sendIntervalMs: 40,
		staleTimeoutMs: 10_000,
		commitGraceMs: 2_000,
		isReadonly: options.isReadonly,
	});
	return { ydoc, collab, stack, sync, layerId };
}

function makeSegment(
	sx: number,
	sy: number,
	ex: number,
	ey: number,
	isMoved: boolean,
): PathSegment {
	return {
		...(isMoved ? { start: { x: sx, y: sy } } : {}),
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: { x: ex, y: ey },
		startPressure: 0.5,
		endPressure: 0.5,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 16,
		isMoved,
	};
}

function makeStrokePath(
	id: string,
	segments: PathSegment[],
	strokeWidths?: Path["strokeWidths"],
): Path {
	return {
		type: "path",
		id,
		segments,
		strokeWidths,
		strokeWidthsBaked: strokeWidths ? true : undefined,
		opacity: 1,
		blendMode: "normal",
		visible: true,
		locked: false,
		filters: [],
		transform: createIdentityTransform(),
	};
}
