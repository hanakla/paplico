import { AiSyntaxParser, type SyntaxNode } from "./syntax";

describe("AiSyntaxParser", () => {
	it("should give an operator the operands written before it, across line breaks", () => {
		const { tree } = parse("1 2\n3 4 5 6 c\n(a\\(b\\)) /Name [1 2] 0 XW");

		expect(tree).toMatchObject([
			operator("c", [1, 2, 3, 4, 5, 6]),
			operator("XW", ["a(b)", { name: "Name" }, [1, 2], 0]),
		]);
	});

	it("should retain values at the end of the stream with their version levels", () => {
		const { tree, diagnostics } = parse("1\n%_(newer)");

		expect(tree).toMatchObject([
			{ kind: "operand", level: 0, value: 1 },
			{ kind: "operand", level: 1, value: "newer" },
		]);
		expect(diagnostics).toEqual({ "operands without an operator": 1 });
	});

	it("should read a line behind `%_` one level deeper", () => {
		const { tree } = parse("0 A\n%_1 A\n%_%_2 A\n3 A");

		expect(tree.map(({ level }) => level)).toEqual([0, 1, 2, 0]);
	});

	it("should leave operands written for older versions to the operator of their level", () => {
		const { tree } = parse("(P) 1 2 3 4\n%_0 A\n%_1 Xw\nE");

		expect(tree).toMatchObject([
			operator("A", [0], 1),
			operator("Xw", [1], 1),
			operator("E", ["P", 1, 2, 3, 4]),
		]);
	});

	it("should leave operands written for older versions out of data written for newer ones", () => {
		const { tree } = parse("(P) 1 2\n%_/Data ,\n%abc~>\nE");

		expect(tree.at(-1)).toMatchObject(operator("E", ["P", 1, 2]));
	});

	it("should give a newer operator the operands written for older versions on its line", () => {
		const { tree } = parse("1 2 %_BS\n%_1 2 Bs");

		expect(tree).toMatchObject([
			operator("BS", [1, 2], 1),
			operator("Bs", [1, 2], 1),
		]);
	});

	it("should not give a newer operator values from before a multiline string", () => {
		const { tree } = parse("7 (a\nb) %_BS\nE");

		expect(tree).toMatchObject([
			operator("BS", ["a\nb"], 1),
			operator("E", [7]),
		]);
	});

	it("should retain operand levels, string bytes and nested array forms", () => {
		const parser = new AiSyntaxParser();
		parser.write(bytesOf("1 2 %_BS\n%_[<FF00> {(text)}] A"));
		const tree = parser.end();

		expect(tree).toMatchObject([
			{
				operator: "BS",
				level: 1,
				operandSources: [
					{ form: "number", level: 0, text: "1" },
					{ form: "number", level: 0, text: "2" },
				],
			},
			{
				operator: "A",
				operandSources: [
					{
						form: "array",
						level: 1,
						close: "]",
						closeLevel: 1,
						items: [
							{
								form: "hex",
								level: 1,
								bytes: Uint8Array.of(255, 0),
								raw: new TextEncoder().encode("FF00"),
							},
							{
								form: "procedure",
								level: 1,
								close: "}",
								items: [
									{
										form: "literal",
										level: 1,
										bytes: new TextEncoder().encode("text"),
									},
								],
							},
						],
					},
				],
			},
		]);
	});

	it("should retain a closing mark that has no opener", () => {
		const { tree, diagnostics } = parse("]");

		expect(tree).toMatchObject([operator("]")]);
		expect(diagnostics).toEqual({ "] without its mark": 1 });
	});

	it("should retain an unclosed mark without inventing its closing mark", () => {
		const { tree, diagnostics } = parse("[1 2");

		expect(tree).toMatchObject([{ operator: "[", operands: [1, 2] }]);
		expect(tree[0]).not.toHaveProperty("close");
		expect(diagnostics).toEqual({ "unclosed [": 1 });
	});

	it("should keep an incomplete string and report that it was not closed", () => {
		const { tree, diagnostics } = parse("(abc");

		expect(tree).toMatchObject([
			{
				kind: "operand",
				value: "abc",
				source: {
					form: "literal",
					bytes: new TextEncoder().encode("abc"),
					incomplete: true,
				},
			},
		]);
		expect(diagnostics).toEqual({
			"incomplete string": 1,
			"operands without an operator": 1,
		});
	});

	it("should retain an empty comment at the end of the stream", () => {
		const { tree } = parse("%");

		expect(tree).toMatchObject([{ kind: "comment", level: 0, comment: "" }]);
	});

	it("should nest what is written between the operators of a pair", () => {
		const { tree } = parse("u\n0 0 m\nq\nf\nQ\nU");

		expect(tree).toMatchObject([
			{
				...operator("u"),
				children: [
					operator("m", [0, 0]),
					{ ...operator("q"), children: [operator("f")], close: operator("Q") },
				],
				close: operator("U"),
			},
		]);
	});

	it("should nest a pair opened at one level and closed at another", () => {
		const { tree, diagnostics } = parse("u\n%_f\nU");

		expect(tree).toMatchObject([
			{
				...operator("u"),
				children: [operator("f", [], 1)],
				close: operator("U"),
			},
		]);
		expect(diagnostics).toEqual({});
	});

	it("should keep a closer that does not close the innermost pair as a plain node", () => {
		const { tree, diagnostics } = parse("u\nQ\nU");

		expect(tree[0]).toMatchObject({
			children: [operator("Q")],
			close: operator("U"),
		});
		expect(diagnostics).toEqual({ "Q not closing u": 1 });
	});

	it("should nest a gradient's ramp and stops in the marks its `BD` closes", () => {
		const { tree, diagnostics } = parse(
			"(G) 0 2 Bd\n[\n<0A>\n0\n1 %_Br\n<0B>\n1 %_Br\n[\n1 2 %_BS\n%_1 2 Bs\nBD",
		);

		expect(tree).toMatchObject([
			{
				...operator("Bd", ["G", 0, 2]),
				children: [
					{
						...operator("[", ["\n", 0, "\v"]),
						children: [
							operator("Br", [1], 1),
							operator("Br", [1], 1),
							{
								...operator("["),
								children: [
									operator("BS", [1, 2], 1),
									operator("Bs", [1, 2], 1),
								],
							},
						],
					},
				],
				close: operator("BD"),
			},
		]);
		expect(diagnostics).toEqual({});
	});

	it("should give an encoding's `TE` the values back to its mark", () => {
		const { tree, diagnostics } = parse("[\n39/quotesingle 96/grave\nTE");

		expect(tree).toMatchObject([
			{
				...operator("["),
				children: [],
				close: operator("TE", [
					39,
					{ name: "quotesingle" },
					96,
					{ name: "grave" },
				]),
			},
		]);
		expect(diagnostics).toEqual({});
	});

	it("should nest a dictionary between `:` and `;`", () => {
		const { tree } = parse("%_/ArtDictionary :\n%_1 /Bool (Clipping) ,\n%_;");

		expect(tree).toMatchObject([
			{
				...operator(":", [{ name: "ArtDictionary" }], 1),
				children: [operator(",", [1, { name: "Bool" }, "Clipping"], 1)],
				close: operator(";", [], 1),
			},
		]);
	});

	it("should nest what is written between a begin comment and its end comment", () => {
		const { tree } = parse("%AI5_BeginLayer\n1 Lb\nLB\n%AI5_EndLayer--");

		expect(tree).toMatchObject([
			{
				kind: "section",
				level: 0,
				begin: "AI5_BeginLayer",
				children: [
					{ ...operator("Lb", [1]), children: [], close: operator("LB") },
				],
				end: "AI5_EndLayer--",
			},
		]);
	});

	it("should keep what older versions read in place of versioned content as its alternate", () => {
		const { tree } = parse(
			"%AI17_Begin_Content_if_version_gt:24 3\n%_1 A\n%AI17_Alternate_Content\n%_2 A\n%AI17_End_Versioned_Content",
		);

		expect(tree[0]).toMatchObject({
			kind: "section",
			children: [operator("A", [1], 1)],
			alternate: [operator("A", [2], 1)],
			alternateMarker: { level: 0, comment: "AI17_Alternate_Content" },
			endLevel: 0,
		});
	});

	it("should keep unmatched operands in their own versioned branch", () => {
		const { tree } = parse(
			"%AI17_Begin_Content_if_version_gt:24 3\n1\n%AI17_Alternate_Content\n2 A\n3\n%AI17_End_Versioned_Content",
		);

		expect(tree[0]).toMatchObject({
			children: [{ kind: "operand", level: 0, value: 1 }],
			alternate: [operator("A", [2]), { kind: "operand", level: 0, value: 3 }],
		});
	});

	it("should leave operands before a versioned section for the outer operator", () => {
		const { tree, diagnostics } = parse(
			"(outer)\n%AI17_Begin_Content_if_version_gt:24 3\n1 A\n%AI17_Alternate_Content\n2 A\n%AI17_End_Versioned_Content\nE",
		);

		expect(tree).toMatchObject([
			{ children: [operator("A", [1])], alternate: [operator("A", [2])] },
			operator("E", ["outer"]),
		]);
		expect(diagnostics).toEqual({});
	});

	it("should retain original bytes of comments and operators", () => {
		const parser = new AiSyntaxParser();
		parser.write(
			bytesOf("%", Uint8Array.of(255), "\n", Uint8Array.of(254), "\n"),
		);

		expect(parser.end()).toMatchObject([
			{ kind: "comment", bytes: Uint8Array.of(255) },
			{ kind: "operator", bytes: Uint8Array.of(254) },
		]);
	});

	it("should retain the source bytes of an escaped string", () => {
		const parser = new AiSyntaxParser();
		parser.write(bytesOf("(a\\050b) A"));

		expect(parser.end()).toMatchObject([
			{
				operator: "A",
				operands: ["a(b"],
				operandSources: [
					{
						form: "literal",
						bytes: new TextEncoder().encode("a(b"),
						raw: new TextEncoder().encode("a\\050b"),
					},
				],
			},
		]);
	});

	it("should read an image's announced bytes and its alpha planes as binary", () => {
		const chunks: number[] = [];
		const parser = new AiSyntaxParser(undefined, (_, chunk) =>
			chunks.push(...chunk),
		);
		parser.write(
			bytesOf(
				"[ 1 0 0 1 0 1 ] 0 0 2 1 2 1 8 3 1 0\n%%BeginData: 9\nXI\n",
				Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8),
				"\n%%EndData",
			),
		);
		const tree = parser.end();

		expect(tree).toMatchObject([
			{
				kind: "section",
				level: 0,
				begin: "%BeginData: 9",
				children: [
					{
						kind: "data",
						level: 0,
						operands: [[1, 0, 0, 1, 0, 1], 0, 0, 2, 1, 2, 1, 8, 3, 1, 0],
						data: 11,
						length: 11,
						bytes: Uint8Array.of(88, 73, 10, 1, 2, 3, 4, 5, 6, 7, 8),
					},
				],
				end: "%EndData",
			},
		]);
		expect(chunks.slice(3)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
	});

	it("should read an image's alpha bytes when earlier values precede its header", () => {
		const { tree, diagnostics } = parseBytes([
			bytesOf(
				"%AI5_BeginRaster\n3600 3600 [1 0 0 1 0 1] 0 0 2 1 2 1 8 3 1 0\n%%BeginData: 9\nXI\n",
				Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8),
				"\n%%EndData\n%AI5_EndRaster\n1 A",
			),
		]);

		expect(tree).toMatchObject([
			{
				children: [
					{
						children: [
							{
								kind: "data",
								data: 11,
								bytes: Uint8Array.of(88, 73, 10, 1, 2, 3, 4, 5, 6, 7, 8),
							},
						],
					},
				],
			},
			operator("A", [1]),
		]);
		expect(diagnostics).toEqual({});
	});

	it("should retain binary bytes independently of the input chunks", () => {
		const parser = new AiSyntaxParser();
		const chunk = bytesOf("%%BeginData: 3\n", Uint8Array.of(0, 128, 255));
		parser.write(chunk);
		chunk.fill(0);
		parser.write(bytesOf("\n%%EndData"));

		expect(parser.end()[0]).toMatchObject({
			children: [{ kind: "data", data: 3, bytes: Uint8Array.of(0, 128, 255) }],
		});
	});

	it("should retain an empty binary block and continue reading", () => {
		const { tree, diagnostics } = parse("%%BeginData: 0\n\n%%EndData\n1 A");

		expect(tree).toMatchObject([
			{ children: [{ kind: "data", data: 0, bytes: new Uint8Array(0) }] },
			operator("A", [1]),
		]);
		expect(diagnostics).toEqual({});
	});

	it("should retain the bytes of an incomplete binary block and report it", () => {
		const { tree, diagnostics } = parseBytes([
			bytesOf("%%BeginData: 4\n", Uint8Array.of(0, 255)),
		]);

		expect(tree[0]).toMatchObject({
			children: [
				{ kind: "data", data: 2, length: 4, bytes: Uint8Array.of(0, 255) },
			],
		});
		expect(diagnostics["incomplete binary data"]).toBe(1);
	});

	it("should retain an incomplete binary block even if no bytes arrived", () => {
		const { tree, diagnostics } = parse("%%BeginData: 4\n");

		expect(tree[0]).toMatchObject({
			children: [
				{ kind: "data", data: 0, length: 4, bytes: new Uint8Array(0) },
			],
		});
		expect(diagnostics["incomplete binary data"]).toBe(1);
	});

	it("should stream binary without retaining it when the tree is not retained", () => {
		const nodes: SyntaxNode[] = [];
		const chunks: number[] = [];
		const parser = new AiSyntaxParser(
			(node) => nodes.push(node),
			(_node, chunk) => chunks.push(...chunk),
			false,
		);
		parser.write(
			bytesOf("%%BeginData: 3\n", Uint8Array.of(0, 128, 255), "\n%%EndData"),
		);
		parser.end();

		expect(chunks).toEqual([0, 128, 255]);
		expect(nodes.find((node) => node.kind === "data")).toMatchObject({
			data: 3,
		});
		expect(nodes.find((node) => node.kind === "data")).not.toHaveProperty(
			"bytes",
		);
	});

	it("should read ASCII85 after `/ASCII85Decode ,` up to `~>`, even on lines that start with `%_`", () => {
		const { tree, diagnostics } = parse(
			"%_/Binary : /ASCII85Decode ,\n%9(:O\n%_(a%%~>\n%_; (Key) ,",
		);

		expect(tree[0]).toMatchObject({
			children: [
				operator(",", [{ name: "ASCII85Decode" }], 1),
				{ kind: "data", level: 1, encoding: "ascii85", data: "9(:O\n_(a%%" },
			],
			close: operator(";", [], 1),
		});
		expect(diagnostics).toEqual({});
	});

	it("should keep incomplete ASCII85 and report its missing terminator", () => {
		const { tree, diagnostics } = parse("/Data ,\n%abc\n1 A");

		expect(tree.slice(1)).toMatchObject([
			{ kind: "data", encoding: "ascii85", data: "abc", incomplete: true },
			operator("A", [1]),
		]);
		expect(diagnostics).toEqual({ "incomplete text data": 1 });
	});

	it("should go on reading tokens on the line after ASCII85 ends", () => {
		const { tree } = parse("%_/Data ,\n%abc~>%_\n%_0 A");

		expect(tree.slice(1)).toMatchObject([
			{ kind: "data", level: 1, operands: [], data: "abc" },
			operator("A", [0], 1),
		]);
	});

	it("should read the hexadecimal data a plugin group announces", () => {
		const { tree } = parse("(Adobe Path Blends) 1 0 3 XP\n%0A0B\n%0C\n0 A");

		expect(tree.slice(1)).toMatchObject([
			{
				kind: "data",
				level: 0,
				encoding: "hex",
				operands: [],
				data: "0A0B\n0C",
			},
			operator("A", [0]),
		]);
	});

	it("should not count whitespace as hexadecimal data digits", () => {
		const { tree, diagnostics } = parse("(Effect) 1 0 3 XP\n%0A 0B\n%0C\n1 A");

		expect(tree.slice(1)).toMatchObject([
			{ kind: "data", encoding: "hex", data: "0A 0B\n0C" },
			operator("A", [1]),
		]);
		expect(diagnostics).toEqual({});
	});

	it("should read a text document as the ASCII85 its dictionary gives", () => {
		const { tree, diagnostics } = parse(
			"%AI11_BeginTextDocument\n/AI11TextDocument : /ASCII85Decode ,\n%_(x\n%%y~>\n;\n%AI11_EndTextDocument",
		);

		expect(tree[0]).toMatchObject({
			kind: "section",
			children: [
				{
					...operator(":", [{ name: "AI11TextDocument" }]),
					children: [
						operator(",", [{ name: "ASCII85Decode" }]),
						{ kind: "data", level: 0, operands: [], data: "_(x\n%y" },
					],
					close: operator(";"),
				},
			],
		});
		expect(diagnostics).toEqual({});
	});

	it("should read a placed image's preview rows after its size line", () => {
		const parser = new AiSyntaxParser();
		parser.write(
			bytesOf(
				"%AI26_BeginPlacedObjectPreview\n1 2 4 32 0 ",
				Uint8Array.of(10, 0x25, 0x5f, 13, 1, 2, 3, 4),
				"\n%AI26_EndPlacedObjectPreview",
			),
		);

		expect(parser.end()[0]).toMatchObject({
			kind: "section",
			children: [{ kind: "data", operands: [1, 2, 4, 32, 0], data: 8 }],
			end: "AI26_EndPlacedObjectPreview",
		});
	});

	it("should read the preview of a newer version behind `%_`", () => {
		const parser = new AiSyntaxParser();
		parser.write(
			bytesOf(
				"%_%AI26_BeginPlacedObjectPreview\n%_1 1 4 32 0 ",
				Uint8Array.of(0x28, 0x7b, 0x5b, 0x25),
				"\n%_%AI26_EndPlacedObjectPreview",
			),
		);

		expect(parser.end()[0]).toMatchObject({
			children: [
				{ kind: "data", level: 1, operands: [1, 1, 4, 32, 0], data: 4 },
			],
		});
		expect(parser.diagnostics).toEqual({});
	});

	it("should read the same tree whatever size the chunks are", () => {
		const data = bytesOf(
			"%AI5_BeginLayer\r\nu\r\n%_/ArtDictionary :\r\n%_/Data ,\r\n%_ab~>%_\r\n%_;\r\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 0\r\n%%BeginData: 6\r\nXI\r\n",
			Uint8Array.of(10, 13, 37),
			"\r\n%%EndData\r\n(x y) 1 2 XP\r\n%0A0B\r\nU\r\n%AI5_EndLayer\r\n",
		);
		const whole = parseBytes([data]);

		for (const size of [1, 2, 3, 7]) {
			const chunks = Array.from(
				{ length: Math.ceil(data.length / size) },
				(_, i) => data.subarray(i * size, (i + 1) * size),
			);
			expect(parseBytes(chunks)).toEqual(whole);
		}
		expect(whole.diagnostics).toEqual({});
	});
});

function parse(text: string) {
	return parseBytes([bytesOf(text)]);
}

function parseBytes(chunks: Uint8Array[]) {
	const parser = new AiSyntaxParser();
	for (const chunk of chunks) parser.write(chunk);
	const tree = parser.end();
	return { tree, diagnostics: parser.diagnostics };
}

function operator(
	name: string,
	operands: unknown[] = [],
	level = 0,
): SyntaxNode {
	return { kind: "operator", level, operator: name, operands } as SyntaxNode;
}

function bytesOf(...parts: (string | Uint8Array)[]): Uint8Array {
	const encoded = parts.map((part) =>
		typeof part === "string" ? new TextEncoder().encode(part) : part,
	);
	const out = new Uint8Array(
		encoded.reduce((sum, part) => sum + part.length, 0),
	);
	let at = 0;
	for (const part of encoded) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}
