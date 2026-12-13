import { describe, expect, it, vi } from "vitest";
import type { AnyArtObject, Document, Path } from "../schema";
import {
	DocumentEvaluatorStack,
	type EvaluatedChangeNotification,
	HOST_EVALUATOR_PRIORITY,
	SESSION_EVALUATOR_PRIORITY,
} from "./DocumentEvaluatorStack";
import { createDefaultDocument, createIdentityTransform } from "./factory";

describe("DocumentEvaluatorStack", () => {
	it("should compose stacked evaluators bottom-to-top and memoize lower stages when upper stage invalidates", () => {
		const p1 = makePath("p1", 10, 20);
		const doc = makeDoc({ p1 });
		const events: EvaluatedChangeNotification[] = [];
		const stack = new DocumentEvaluatorStack(doc, {
			onEvaluatedChange: (ev) => events.push(ev),
		});

		let timelineOffset = 100;
		const hostEvalSpy = vi.fn((input: Document) => {
			const base = input.objects.p1 as Path;
			return {
				objects: new Map<string, AnyArtObject>([
					[
						"p1",
						{
							...base,
							transform: {
								...base.transform,
								x: base.transform.x + timelineOffset,
							},
						},
					],
				]),
			};
		});

		let sessionOpacity = 0.5;
		const sessionEvalSpy = vi.fn((input: Document) => {
			const prev = input.objects.p1 as Path;
			return {
				objects: new Map<string, AnyArtObject>([
					["p1", { ...prev, opacity: sessionOpacity }],
				]),
				volatileIds: new Set(["p1"]),
			};
		});

		// Register out of order to verify priority sorting
		const sessionHandle = stack.addEvaluator({
			priority: SESSION_EVALUATOR_PRIORITY,
			evaluate: sessionEvalSpy,
		});
		const hostHandle = stack.addEvaluator({
			priority: HOST_EVALUATOR_PRIORITY,
			evaluate: hostEvalSpy,
		});

		const evaluated1 = stack.getEvaluatedDocument().objects.p1 as Path;
		expect(evaluated1.transform.x).toBe(110);
		expect(evaluated1.opacity).toBe(0.5);
		expect(stack.getAuthoringDocument().objects.p1.transform.x).toBe(10);
		expect(stack.getAuthoringDocument().objects.p1.opacity).toBe(1);
		expect(stack.getVolatileIds().has("p1")).toBe(true);

		hostEvalSpy.mockClear();
		sessionEvalSpy.mockClear();

		// Invalidating the upper session stage must NOT re-run the lower host stage
		sessionOpacity = 0.25;
		sessionHandle.invalidate();

		expect(hostEvalSpy).not.toHaveBeenCalled();
		expect(sessionEvalSpy).toHaveBeenCalledTimes(1);
		expect((stack.getEvaluatedDocument().objects.p1 as Path).transform.x).toBe(
			110,
		);
		expect(stack.getEvaluatedDocument().objects.p1.opacity).toBe(0.25);

		// Invalidating the lower host stage re-runs both host and session stages
		timelineOffset = 250;
		hostHandle.invalidate();

		expect(hostEvalSpy).toHaveBeenCalledTimes(1);
		expect(sessionEvalSpy).toHaveBeenCalledTimes(2);
		expect((stack.getEvaluatedDocument().objects.p1 as Path).transform.x).toBe(
			260,
		);
		expect(stack.getEvaluatedDocument().objects.p1.opacity).toBe(0.25);

		sessionHandle.dispose();
		expect(stack.getVolatileIds().size).toBe(0);
		expect(stack.getEvaluatedDocument().objects.p1.opacity).toBe(1);
		expect((stack.getEvaluatedDocument().objects.p1 as Path).transform.x).toBe(
			260,
		);
	});

	it("should keep getPreToolPreviewDocument clean of tool previews while reflecting host/session stages", () => {
		const p1 = makePath("p1", 0, 0);
		const stack = new DocumentEvaluatorStack(makeDoc({ p1 }));

		stack.addEvaluator({
			priority: HOST_EVALUATOR_PRIORITY,
			evaluate: (input) => ({
				objects: new Map([
					[
						"p1",
						{
							...input.objects.p1,
							transform: { ...input.objects.p1.transform, x: 50 },
						},
					],
				]),
			}),
		});

		const toolPreviewPath: Path = {
			...(stack.getEvaluatedDocument().objects.p1 as Path),
			transform: { ...createIdentityTransform(), x: 999 },
		};
		stack.setToolPreview("p1", toolPreviewPath);

		expect(stack.getEvaluatedDocument().objects.p1.transform.x).toBe(999);
		expect(stack.getPreToolPreviewDocument().objects.p1.transform.x).toBe(50);
		expect(stack.getAuthoringDocument().objects.p1.transform.x).toBe(0);
		expect(stack.getVolatileIds().has("p1")).toBe(true);

		stack.clearToolPreview("p1");
		expect(stack.getEvaluatedDocument().objects.p1.transform.x).toBe(50);
		expect(stack.getVolatileIds().size).toBe(0);
	});

	it("should run mutationInterceptor top-to-bottom and allow swallowing or transforming updates", () => {
		const p1 = makePath("p1", 10, 0);
		const stack = new DocumentEvaluatorStack(makeDoc({ p1 }));
		const order: string[] = [];
		let capturedKeyframeX: number | null = null;

		stack.addEvaluator({
			priority: HOST_EVALUATOR_PRIORITY,
			evaluate: (input) => ({
				objects: new Map([
					[
						"p1",
						{
							...input.objects.p1,
							transform: { ...input.objects.p1.transform, x: 110 },
						},
					],
				]),
			}),
			mutationInterceptor: ({ authoringElement, updates }) => {
				order.push("host");
				if (!updates.transform) return updates;
				capturedKeyframeX = updates.transform.x - authoringElement.transform.x;
				const { transform: _consumed, ...rest } = updates;
				return Object.keys(rest).length > 0 ? rest : null;
			},
		});

		stack.addEvaluator({
			priority: SESSION_EVALUATOR_PRIORITY,
			evaluate: (input) => ({
				objects: new Map([
					[
						"p1",
						{
							...input.objects.p1,
							transform: {
								...input.objects.p1.transform,
								x: input.objects.p1.transform.x * 2,
							},
						},
					],
				]),
			}),
			mutationInterceptor: ({ updates }) => {
				order.push("session");
				if (!updates.transform) return updates;
				return {
					...updates,
					transform: {
						...updates.transform,
						x: updates.transform.x / 2,
					},
				};
			},
		});

		// Evaluated x is (10 + 100) * 2 = 220. User moves it to 300 in evaluated space:
		// session unscales 300 -> 150, host records keyframe 150 - 10 = 140 and swallows transform.
		const remaining = stack.interceptMutation("p1", {
			transform: { ...createIdentityTransform(), x: 300 },
		});

		expect(order).toEqual(["session", "host"]);
		expect(capturedKeyframeX).toBe(140);
		expect(remaining).toBeNull();
	});

	it("should detect transformOnly deltas and track virtual object additions/deletions", () => {
		const p1 = makePath("p1", 0, 0);
		const virtualChild = makePath("virtual-1", 5, 5);
		const events: EvaluatedChangeNotification[] = [];
		const stack = new DocumentEvaluatorStack(makeDoc({ p1 }), {
			onEvaluatedChange: (ev) => events.push(ev),
		});

		const x = 20;
		let includeVirtual = false;
		const handle = stack.addEvaluator({
			evaluate: (input) => {
				const objects = new Map<string, AnyArtObject>([
					[
						"p1",
						{
							...input.objects.p1,
							transform: { ...input.objects.p1.transform, x },
						},
					],
				]);
				if (includeVirtual) {
					objects.set(virtualChild.id, virtualChild);
				}
				return { objects };
			},
		});

		expect(events).toHaveLength(1);
		expect(events[0].transformOnly).toBe(true);
		expect([...events[0].delta.updated.keys()]).toEqual(["p1"]);

		// Adding a virtual object is not transform-only
		includeVirtual = true;
		handle.invalidate();
		expect(events.at(-1)?.transformOnly).toBe(false);
		expect([...(events.at(-1)?.delta.added.keys() ?? [])]).toEqual([
			"virtual-1",
		]);

		// Removing a virtual object emits delta.deleted
		includeVirtual = false;
		handle.invalidate();
		expect([...(events.at(-1)?.delta.deleted ?? [])]).toEqual(["virtual-1"]);
	});

	it("should keep tool previews above high-priority evaluators, batch setToolPreviews, and block virtual element writes", () => {
		const p1 = makePath("p1", 0, 0);
		const p2 = makePath("p2", 10, 10);
		const virtualEl = makePath("virtual-1", 50, 50);
		const events: EvaluatedChangeNotification[] = [];
		const stack = new DocumentEvaluatorStack(makeDoc({ p1, p2 }), {
			onEvaluatedChange: (ev) => events.push(ev),
		});

		stack.addEvaluator({
			priority: 500,
			evaluate: (input) => ({
				objects: new Map<string, AnyArtObject>([
					[
						"p1",
						{
							...input.objects.p1,
							transform: { ...input.objects.p1.transform, x: 100 },
						},
					],
					[virtualEl.id, virtualEl],
				]),
			}),
		});

		events.length = 0;
		stack.setToolPreviews([
			["p1", { ...p1, transform: { ...p1.transform, x: 999 } }],
			["p2", { ...p2, transform: { ...p2.transform, y: 888 } }],
		]);

		// Batch emits a single notification
		expect(events).toHaveLength(1);
		expect(events[0].isToolPreviewOnly).toBe(true);
		// Pre-tool-preview document still reflects the priority:500 stage (x=100), not tool preview (x=999)
		expect(stack.getPreToolPreviewDocument().objects.p1.transform.x).toBe(100);
		expect(stack.getEvaluatedDocument().objects.p1.transform.x).toBe(999);
		expect(stack.getEvaluatedDocument().objects.p2.transform.y).toBe(888);

		// Virtual element not in authoringDoc must never pass mutations through to Y.Doc
		expect(stack.interceptMutation("virtual-1", { opacity: 0.5 })).toBeNull();

		// Cross-slice evaluation on setAuthoringArtboards propagates object updates
		stack.addEvaluator({
			priority: 10,
			evaluate: (input) => ({
				objects: new Map<string, AnyArtObject>([
					[
						"p2",
						{
							...input.objects.p2,
							opacity: input.artboards.length > 0 ? 0.25 : 1,
						},
					],
				]),
			}),
		});
		stack.clearAllToolPreviews();
		const abResult = stack.setAuthoringArtboards([
			{
				id: "ab-1",
				name: "Stage",
				x: 0,
				y: 0,
				width: 800,
				height: 600,
			},
		]);
		expect(abResult.artboardsChanged).toBe(true);
		expect(abResult.hasObjectChanges).toBe(true);
		expect(abResult.evaluatedDoc.objects.p2.opacity).toBe(0.25);
	});

	it("should pass mutations through for newly added in-transaction element IDs while blocking evaluator-injected virtual IDs", () => {
		const p1 = makePath("p1", 0, 0);
		const virtualEl = makePath("virtual-1", 20, 30);
		const stack = new DocumentEvaluatorStack(makeDoc({ p1 }));

		// With 0 evaluators, a newly added ID not yet synced to authoringDoc passes through
		expect(
			stack.interceptMutation("newly-added-0", {
				transform: { ...p1.transform, x: 42 },
			}),
		).toEqual({
			transform: { ...p1.transform, x: 42 },
		});

		stack.addEvaluator({
			evaluate: () => ({
				objects: new Map<string, AnyArtObject>([[virtualEl.id, virtualEl]]),
			}),
		});

		// With active evaluators, a newly added ID still passes through
		expect(
			stack.interceptMutation("newly-added-1", {
				transform: { ...p1.transform, y: 84 },
			}),
		).toEqual({
			transform: { ...p1.transform, y: 84 },
		});
		// Evaluator-injected virtual ID is still blocked
		expect(stack.interceptMutation(virtualEl.id, { opacity: 0.5 })).toBeNull();
	});

	it("should isolate exceptions thrown by evaluate() or mutationInterceptor without breaking sync", () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const p1 = makePath("p1", 10, 0);
			const stack = new DocumentEvaluatorStack(makeDoc({ p1 }));

			let shouldThrow = true;
			stack.addEvaluator({
				priority: 0,
				evaluate: () => {
					if (shouldThrow) throw new Error("boom in evaluate");
					return null;
				},
				mutationInterceptor: () => {
					throw new Error("boom in interceptor");
				},
			});

			stack.addEvaluator({
				priority: 10,
				evaluate: (doc) => ({
					objects: new Map<string, AnyArtObject>([
						[
							"p1",
							{
								...doc.objects.p1,
								transform: { ...doc.objects.p1.transform, x: 75 },
							},
						],
					]),
				}),
			});

			// Downstream stage still ran and received authoring input despite stage 0 throwing
			expect(stack.getEvaluatedDocument().objects.p1.transform.x).toBe(75);
			// Throwing interceptor falls back to passing updates through
			expect(stack.interceptMutation("p1", { opacity: 0.4 })).toEqual({
				opacity: 0.4,
			});

			// Authoring delta updates continue syncing cleanly even while stage 0 throws
			const p2 = makePath("p2", 5, 5);
			const notif = stack.applyAuthoringObjectsDelta({
				added: new Map([[p2.id, p2]]),
				updated: new Map(),
				deleted: new Set(),
			});
			expect(notif.evaluatedDoc.objects.p2).toBe(p2);

			shouldThrow = false;
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("should preserve active tool previews across authoring updates and drop them only on deletion", () => {
		const p1 = makePath("p1", 0, 0);
		const stack = new DocumentEvaluatorStack(makeDoc({ p1 }));
		const previewP1 = makePath("p1", 500, 0);
		stack.setToolPreview("p1", previewP1);

		const updatedNotification = stack.applyAuthoringObjectsDelta({
			added: new Map(),
			updated: new Map([["p1", { ...p1, opacity: 0.5 }]]),
			deleted: new Set(),
		});
		expect(stack.hasToolPreview("p1")).toBe(true);
		expect(updatedNotification.evaluatedDoc.objects.p1).toBe(previewP1);

		const deletedNotification = stack.applyAuthoringObjectsDelta({
			added: new Map(),
			updated: new Map(),
			deleted: new Set(["p1"]),
		});
		expect(stack.hasToolPreview("p1")).toBe(false);
		expect(deletedNotification.evaluatedDoc.objects.p1).toBeUndefined();
	});

	it("should preserve null prototype on objects across authoring deltas and stage overrides", () => {
		const initialDoc = createDefaultDocument("doc-null-proto");
		initialDoc.objects.p1 = makePath("p1", 0, 0);
		const stack = new DocumentEvaluatorStack(initialDoc);

		stack.addEvaluator({
			evaluate: () => ({
				objects: new Map([["p1", makePath("p1", 10, 20)]]),
			}),
		});
		expect(
			Object.getPrototypeOf(stack.getEvaluatedDocument().objects),
		).toBeNull();

		stack.setToolPreview("p1", makePath("p1", 30, 40));
		expect(
			Object.getPrototypeOf(stack.getEvaluatedDocument().objects),
		).toBeNull();

		stack.applyAuthoringObjectsDelta({
			added: new Map([["toString", makePath("toString", 5, 5)]]),
			updated: new Map(),
			deleted: new Set(),
		});
		expect(
			Object.getPrototypeOf(stack.getAuthoringDocument().objects),
		).toBeNull();
		expect(
			Object.getPrototypeOf(stack.getEvaluatedDocument().objects),
		).toBeNull();
		expect("valueOf" in stack.getEvaluatedDocument().objects).toBe(false);
		const key: string = "toString";
		expect(stack.getEvaluatedDocument().objects[key]?.id).toBe("toString");
	});
});

function makePath(id: string, x: number, y: number): Path {
	return {
		type: "path",
		id,
		segments: [],
		opacity: 1,
		blendMode: "normal",
		visible: true,
		locked: false,
		filters: [],
		transform: {
			...createIdentityTransform(),
			x,
			y,
		},
	};
}

function makeDoc(objects: Record<string, AnyArtObject>): Document {
	return {
		...createDefaultDocument("doc-1"),
		objects,
	};
}
