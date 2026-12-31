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
			if (agents.includes("*") && value)
				rules.push({ allow: name === "allow", pattern: encoded(value) });
		}
	}
	return (written) => {
		const path = encoded(written);
		const matching = rules.filter(({ pattern }) => matches(pattern, path));
		// The longest rule wins, and Allow wins a tie.
		matching.sort(
			(a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow),
		);
		return matching.length > 0 && !matching[0].allow;
	};
}

/** The same characters written the same way: /café and /caf%c3%a9 are one path. */
function encoded(path: string): string {
	try {
		return encodeURI(decodeURI(path));
	} catch {
		return path;
	}
}

/** A rule is the start of a path. `*` is any text, and `$` at the end is the end of the path. */
function matches(pattern: string, path: string): boolean {
	const toEnd = pattern.endsWith("$");
	const [first, ...rest] = (toEnd ? pattern.slice(0, -1) : pattern).split("*");
	if (!path.startsWith(first)) return false;
	const last = toEnd ? rest.pop() : undefined;
	let at = first.length;
	for (const piece of rest) {
		const next = path.indexOf(piece, at);
		if (next < 0) return false;
		at = next + piece.length;
	}
	if (!toEnd) return true;
	return last === undefined
		? at === path.length
		: path.length - last.length >= at && path.endsWith(last);
}
