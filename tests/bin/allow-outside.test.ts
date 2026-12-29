import { afterEach, describe, expect, it, vi } from "vitest";

// The real command parser, with `eds agents` replaced to report what the flag did.
const seen = vi.hoisted(() => [] as Array<string | undefined>);
vi.mock("../../src/commands/agents.js", () => ({
	agents: async () => {
		const { agentRefusal } = await import("../../src/lib/agents/confine.js");
		seen.push(await agentRefusal("cursor"));
	},
}));

async function refusalWith(...args: string[]) {
	seen.length = 0;
	vi.resetModules();
	const argv = process.argv;
	process.argv = ["node", "eds", ...args];
	try {
		await import("../../src/bin/eds.js");
		await vi.waitFor(() => expect(seen.length).toBe(1));
	} finally {
		process.argv = argv;
	}
	return seen[0];
}

describe("eds --allow-outside", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("is needed for an agent that can reach outside the project", async () => {
		vi.stubEnv("EDS_CONFINED_ONLY", "");
		expect(await refusalWith("agents")).toContain("--allow-outside");
		expect(await refusalWith("agents", "--allow-outside")).toBeUndefined();
		expect(await refusalWith("--allow-outside", "agents")).toBeUndefined();
	});
});
