/** Which paths robots.txt keeps every crawler from, read as search engines read it. */
export function blockedBy(robots: string): (path: string) => boolean {
	const rules: Array<{ allow: boolean; pattern: string }> = [];
	let agents: string[] = [];
	let inRules = false;
	for (const line of robots.split(/\r?\n/)) {
		const [, field, value] = /^\s*([\w-]+)\s*:\s*([^#]*?)\s*(?:#.*)?$/.exec(line) ?? [];
		const name = field?.toLowerCase();
		if (name === "user-agent") {
			// Several agents in a row share the rules after them.
			if (inRules) agents = [];
			inRules = false;
			agents.push(value);
		} else if (name === "allow" || name === "disallow") {
			inRules = true;
			// An empty Disallow forbids nothing.
			if (agents.includes("*") && value) rules.push({ allow: name === "allow", pattern: value });
		}
	}
	return (path) => {
		const matching = rules.filter(({ pattern }) => matches(pattern, path));
		// The longest rule wins, and Allow wins a tie.
		matching.sort(
			(a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow),
		);
		return matching.length > 0 && !matching[0].allow;
	};
}

/** A rule is the start of a path. `*` is any text, and `$` at the end is the end of the path. */
function matches(pattern: string, path: string): boolean {
	const open = pattern.replace(/\$$/, "");
	const text = open.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*");
	return new RegExp(`^${text}${open === pattern ? "" : "$"}`).test(path);
}
