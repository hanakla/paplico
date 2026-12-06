import type { NavItem } from "../_docsShell/nav";

export const devDocsNav: NavItem[] = [
	{ title: "Introduction", href: "/devdocs" },
	{
		title: "Data Flow",
		href: "/devdocs/data-flow",
		children: [
			{ title: "Document Schema", href: "/devdocs/data-flow/document-schema" },
			{ title: "Spatial Index", href: "/devdocs/data-flow/spatial-index" },
		],
	},
	{
		title: "Brush System",
		href: "/devdocs/brush-system",
		children: [
			{
				title: "Input and Fitting",
				href: "/devdocs/brush-system/input-and-fitting",
			},
			{
				title: "Dynamics and Commit",
				href: "/devdocs/brush-system/dynamics-and-commit",
			},
		],
	},
	{
		title: "Tutorials",
		href: "/devdocs/tutorials",
		children: [
			{
				title: "1. 3つの座標の世界",
				href: "/devdocs/tutorials/01-coordinates",
			},
			{
				title: "2. 四角い箱 (AABB) と箱詰め",
				href: "/devdocs/tutorials/02-bounds",
			},
			{
				title: "3. 四分木 (Quadtree)",
				href: "/devdocs/tutorials/03-quadtree",
			},
			{
				title: "4. 線分との距離と符号付き面積",
				href: "/devdocs/tutorials/04-distance-and-area",
			},
			{
				title: "5. 点の内外判定と巻き数",
				href: "/devdocs/tutorials/05-hit-test",
			},
			{
				title: "6. 線分の比とベジェ曲線・分割",
				href: "/devdocs/tutorials/06-bezier-and-split",
			},
			{
				title: "7. 曲線のフラット化",
				href: "/devdocs/tutorials/07-bezier-flatten",
			},
			{
				title: "8. 曲線の傾きとぴったりの箱",
				href: "/devdocs/tutorials/08-bezier-tight-bounds",
			},
			{
				title: "9. 曲線の長さと一番近い点",
				href: "/devdocs/tutorials/09-arc-length-and-closest",
			},
			{
				title: "10. 円・星形とカド丸め",
				href: "/devdocs/tutorials/10-shapes-and-corner-radius",
			},
			{
				title: "11. アフィン変換と選択枠",
				href: "/devdocs/tutorials/11-affine-and-resize",
			},
			{
				title: "12. 4隅の奥行き変形",
				href: "/devdocs/tutorials/12-perspective-warp",
			},
			{
				title: "13. 手ぶれ補正と折れ角検出",
				href: "/devdocs/tutorials/13-smoothing-and-corners",
			},
			{
				title: "14. ベジェ曲線フィッティング",
				href: "/devdocs/tutorials/14-bezier-fitting",
			},
			{
				title: "15. 線の太さ・カド結合・ブラシ",
				href: "/devdocs/tutorials/15-stroke-and-brush",
			},
			{
				title: "16. 曲線の交点・分割・スカルプト",
				href: "/devdocs/tutorials/16-intersection-and-split",
			},
			{
				title: "17. 図形の足し算・引き算",
				href: "/devdocs/tutorials/17-boolean-ops",
			},
			{
				title: "18. 変形フィルタ・ブレンド・反復",
				href: "/devdocs/tutorials/18-filters-blend-repeat",
			},
			{
				title: "19. 多角形の耳切り分割",
				href: "/devdocs/tutorials/19-ear-clipping",
			},
			{
				title: "20. Sparse Strips と文字流し込み",
				href: "/devdocs/tutorials/20-sparse-strips",
			},
			{
				title: "21. メッシュグラデーションとワープ",
				href: "/devdocs/tutorials/21-coons-patch-and-mesh",
			},
			{
				title: "22. 距離マップ (JFA) とバケツ塗り",
				href: "/devdocs/tutorials/22-sdf-and-bucket-fill",
			},
			{
				title: "23. 3D立体・カメラ投影・関節IK",
				href: "/devdocs/tutorials/23-3d-extrude-revolve-ik",
			},
		],
	},
	{
		title: "Renderer",
		href: "/devdocs/renderer",
		children: [
			{ title: "Pipeline", href: "/devdocs/renderer/pipeline" },
			{ title: "Planner", href: "/devdocs/renderer/planner" },
			{ title: "Caches", href: "/devdocs/renderer/caches" },
			{ title: "Clipping", href: "/devdocs/renderer/clipping" },
			{ title: "Elements", href: "/devdocs/renderer/elements" },
			{ title: "Path Rendering", href: "/devdocs/renderer/path-rendering" },
			{ title: "Text Rendering", href: "/devdocs/renderer/text-rendering" },
			{ title: "Brush", href: "/devdocs/renderer/brush" },
			{ title: "UI", href: "/devdocs/renderer/ui" },
			{ title: "Filters", href: "/devdocs/renderer/filters" },
			{ title: "Filter Authoring", href: "/devdocs/renderer/filter-authoring" },
			{ title: "HDR", href: "/devdocs/renderer/hdr" },
			{ title: "Glossary", href: "/devdocs/renderer/glossary" },
		],
	},
];
