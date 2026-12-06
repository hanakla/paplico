"use client";

import { BookOpen, Compass, Paintbrush } from "lucide-react";

// lint-unused-ignore
export function MathBridgeCard({
	schoolUnits,
	bridgeIdea,
	paplicoUse,
}: {
	schoolUnits: string[];
	bridgeIdea: string;
	paplicoUse: string;
}) {
	return (
		<div className="my-5 rounded-xl border border-border bg-muted/55 p-4 text-sm">
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				<div className="flex flex-col gap-1.5">
					<div className="flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-300">
						<BookOpen size={15} />
						<span>中学校で習う単元</span>
					</div>
					<div className="flex flex-wrap gap-1.5">
						{schoolUnits.map((unit) => (
							<span
								key={unit}
								className="rounded-md border border-border bg-background px-2 py-0.5 text-xs font-medium text-foreground"
							>
								{unit}
							</span>
						))}
					</div>
				</div>

				<div className="flex flex-col gap-1">
					<div className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
						<Compass size={15} />
						<span>そこから広げる考え方</span>
					</div>
					<p className="m-0 leading-relaxed text-foreground">{bridgeIdea}</p>
				</div>

				<div className="flex flex-col gap-1">
					<div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
						<Paintbrush size={15} />
						<span>お絵かきソフトでの出番</span>
					</div>
					<p className="m-0 leading-relaxed text-foreground">{paplicoUse}</p>
				</div>
			</div>
		</div>
	);
}
