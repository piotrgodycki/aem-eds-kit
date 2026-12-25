/**
 * `eds issue tests`: what QA should test once a bug is fixed. An agent reads the
 * block and suggests scenarios and edge cases for the problem. A person picks
 * the ones that go into the bug.
 */

export interface TestCase {
	kind: "scenario" | "edge";
	text: string;
}

export interface BugToTest {
	block: string;
	/** Where the block's code is, inside the project: its draft or `blocks/<name>`. */
	code: string;
	/** What's wrong, in the reporter's words. */
	problem: string;
	/** The element's CSS selector, when the reporter picked one. */
	element?: string;
	device?: string;
}

const MAX_CASES = 10;

export function buildTestsPrompt(bug: BugToTest): string {
	return [
		"You help a QA person report a bug in a block of the AEM Edge Delivery Services project in the current folder.",
		"Suggest what to test once the bug is fixed. You may read the project's files; you can't change them.",
		`The block is "${bug.block}" and its code is in ${bug.code}/. Read it first: its fields, variants, breakpoints and states say what can go wrong.`,
		"",
		`What's wrong: ${bug.problem.trim()}`,
		...(bug.element ? [`Element: ${bug.element}`] : []),
		...(bug.device ? [`Device: ${bug.device}`] : []),
		"",
		"Answer with these lines and nothing else:",
		"SCENARIO: <something a person does or looks at, and what they should see>",
		"EDGE: <unusual content, size or state in which the fix could break>",
		"",
		"Give 2 to 4 scenarios and 2 to 4 edge cases, the most likely to fail first.",
		"The first scenario checks the bug itself. Another checks that what worked before still works.",
		"Each is one short sentence a person can check in a browser without reading code.",
		"Only name content, variants and behaviour the block really has.",
		"Write in the language the problem is written in. No em dashes and no semicolons.",
	].join("\n");
}

/** The cases from the agent's answer. Lines in any other form are left out. */
export function parseTestCases(reply: string): TestCase[] {
	const cases: TestCase[] = [];
	for (const line of reply.split("\n")) {
		const m = /^[\s\-*\d.]*\**(SCENARIO|EDGE)\**:\**\s*(.+)$/.exec(line);
		if (m) cases.push({ kind: m[1] === "EDGE" ? "edge" : "scenario", text: m[2].trim() });
	}
	return cases.slice(0, MAX_CASES);
}
