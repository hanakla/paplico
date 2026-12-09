import { CircleAlert, CircleCheck } from "lucide-react";
import { Spinner } from "@/components/Spinner";

/** One step of the desktop sign-in, as the browser tab reports it to the user. */
export function AuthStatus({
	kind,
	title,
	detail,
}: {
	kind: "progress" | "success" | "error";
	title: string;
	detail?: string;
}) {
	return (
		<div
			className="flex max-w-sm flex-col items-center gap-2 text-center"
			role={kind === "error" ? "alert" : "status"}
		>
			{kind === "progress" && <Spinner $size="md" />}
			{kind === "success" && <CircleCheck className="size-6 text-success" />}
			{kind === "error" && <CircleAlert className="size-6 text-danger" />}
			<p className="font-medium">{title}</p>
			{detail && <p className="text-sm text-muted-foreground">{detail}</p>}
		</div>
	);
}
