import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
const SETTINGS_PATHS = [
	path.join(ROOT_DIR, ".claude/settings.json"),
	path.join(ROOT_DIR, ".claude/settings.local.json"),
];

function main() {
	const input = JSON.parse(readFileSync(0, "utf8") || "{}");
	const { allow, deny } = loadPermissionRules();
	const result = evaluateToolCall(input.toolCall, allow, deny);
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

main();

function loadPermissionRules() {
	const allow = [];
	const deny = [];
	for (const filePath of SETTINGS_PATHS) {
		try {
			const data = JSON.parse(readFileSync(filePath, "utf8"));
			allow.push(...(data.permissions?.allow ?? []));
			deny.push(...(data.permissions?.deny ?? []));
		} catch {
			// Ignore missing or unreadable settings files (e.g. local file not present).
		}
	}
	return { allow, deny };
}

function evaluateToolCall(toolCall, allow, deny) {
	if (!toolCall?.name) return { decision: "ask" };

	if (toolCall.name === "run_command") {
		const commandLine = String(toolCall.args?.CommandLine ?? "").trim();
		if (!commandLine) return { decision: "ask" };

		const segments = splitCommandSegments(commandLine);
		for (const segment of segments) {
			const matchedDeny = findMatchingBashRule(segment, deny);
			if (matchedDeny) {
				return {
					decision: "deny",
					reason: `Blocked by .claude/settings deny rule: ${matchedDeny}`,
				};
			}
		}

		if (
			!hasCommandSubstitution(commandLine) &&
			segments.length > 0 &&
			segments.every((segment) => findMatchingBashRule(segment, allow))
		) {
			return { decision: "allow" };
		}
		return { decision: "ask" };
	}

	const mcpName = resolveMcpToolName(toolCall);
	if (mcpName) {
		const matchedDeny = findMatchingMcpRule(mcpName, deny);
		if (matchedDeny) {
			return {
				decision: "deny",
				reason: `Blocked by .claude/settings deny rule: ${matchedDeny}`,
			};
		}
		if (findMatchingMcpRule(mcpName, allow)) {
			return { decision: "allow" };
		}
	}

	return { decision: "ask" };
}

function splitCommandSegments(commandLine) {
	return commandLine
		.split(/\s*(?:&&|\|\||[;|\n])\s*/)
		.map((s) => s.trim())
		.filter(Boolean);
}

function hasCommandSubstitution(commandLine) {
	return commandLine.includes("$(") || commandLine.includes("`");
}

function findMatchingBashRule(segment, rules) {
	for (const rule of rules) {
		const match = /^Bash\((.+)\)$/.exec(rule);
		if (!match) continue;
		if (matchesBashPattern(segment, match[1])) return rule;
	}
	return null;
}

function matchesBashPattern(segment, pattern) {
	if (pattern.endsWith(":*")) {
		const prefix = pattern.slice(0, -2);
		const trimmed = prefix.trimEnd();
		if (segment === trimmed) return true;
		return segment.startsWith(prefix.endsWith(" ") ? prefix : `${prefix} `);
	}
	if (pattern.includes("*")) {
		const trimmedPrefix = pattern.endsWith(" *") ? pattern.slice(0, -2) : null;
		if (trimmedPrefix && segment === trimmedPrefix) return true;
		return globToRegex(pattern).test(segment);
	}
	return segment === pattern;
}

function resolveMcpToolName(toolCall) {
	if (toolCall.name === "call_mcp_tool") {
		const server = toolCall.args?.ServerName;
		const tool = toolCall.args?.ToolName;
		return server && tool ? `mcp__${server}__${tool}` : null;
	}
	if (toolCall.name.startsWith("mcp__")) {
		return toolCall.name;
	}
	return null;
}

function findMatchingMcpRule(mcpName, rules) {
	for (const rule of rules) {
		if (!rule.startsWith("mcp__")) continue;
		if (globToRegex(rule).test(mcpName)) return rule;
	}
	return null;
}

function globToRegex(pattern) {
	return new RegExp(
		`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
	);
}
