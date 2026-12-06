"use client";

import { ArrowRight, Cpu, Gpu } from "lucide-react";
import { useState } from "react";

// lint-unused-ignore
export function DualCodingSection({
	cpuTitle = "ステップ1：CPU（TypeScript）で1つずつ計算しよう",
	gpuTitle = "ステップ2：GPU（WGSL / 配列）でいっせいに動かそう",
	bridgeSummary,
	cpuContent,
	gpuContent,
}: {
	cpuTitle?: string;
	gpuTitle?: string;
	bridgeSummary: string;
	cpuContent: React.ReactNode;
	gpuContent: React.ReactNode;
}) {
	const [activeTab, setActiveTab] = useState<"cpu" | "gpu">("cpu");

	return (
		<div className="my-6">
			<div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/55 p-1.5">
				<button
					type="button"
					onClick={() => setActiveTab("cpu")}
					className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-colors sm:text-sm ${
						activeTab === "cpu"
							? "bg-blue-600 text-white shadow-xs"
							: "border border-border bg-background text-foreground hover:bg-muted-hover"
					}`}
				>
					<Cpu size={16} />
					<span>{cpuTitle}</span>
				</button>
				<ArrowRight
					size={16}
					className="hidden text-muted-foreground sm:block"
				/>
				<button
					type="button"
					onClick={() => setActiveTab("gpu")}
					className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-colors sm:text-sm ${
						activeTab === "gpu"
							? "bg-emerald-700 text-white shadow-xs"
							: "border border-border bg-background text-foreground hover:bg-muted-hover"
					}`}
				>
					<Gpu size={16} />
					<span>{gpuTitle}</span>
				</button>
			</div>

			{activeTab === "gpu" && (
				<div className="mb-3 rounded-lg border border-emerald-600/40 bg-emerald-500/10 px-4 py-3 text-sm text-foreground">
					<p className="m-0 font-semibold text-emerald-800 dark:text-emerald-300">
						CPU から GPU への切り替えポイント
					</p>
					<p className="mt-1 mb-0 leading-relaxed">{bridgeSummary}</p>
				</div>
			)}

			{activeTab === "cpu" ? cpuContent : gpuContent}
		</div>
	);
}
