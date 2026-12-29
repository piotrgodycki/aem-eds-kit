import { afterEach, describe, expect, it } from "vitest";
import {
	agentRefusal,
	allowOutside,
	confinedOnly,
	confinedToProject,
} from "../../src/lib/agents/confine.js";

describe("keeping an agent to the project", () => {
	afterEach(() => {
		delete process.env.EDS_CONFINED_ONLY;
		allowOutside(false);
	});

	it("trusts Claude Code only when it has --restricted", async () => {
		expect(await confinedToProject("claude", async () => true)).toBe(true);
		expect(await confinedToProject("claude", async () => false)).toBe(false);
	});

	it("keeps local models in and Cursor out; Codex only where eds can sandbox it", async () => {
		const never = async () => false;
		expect(await confinedToProject("ollama", never)).toBe(true);
		expect(await confinedToProject("local", never)).toBe(true);
		expect(await confinedToProject("cursor", never, () => true)).toBe(false);
		expect(await confinedToProject("codex", never, () => true)).toBe(true);
		expect(await confinedToProject("codex", never, () => false)).toBe(false);
	});

	it("is opt-in through EDS_CONFINED_ONLY=1", () => {
		expect(confinedOnly()).toBe(false);
		process.env.EDS_CONFINED_ONLY = "1";
		expect(confinedOnly()).toBe(true);
	});

	it("refuses Cursor until the person passes --allow-outside", async () => {
		expect(await agentRefusal("cursor")).toContain("--allow-outside");
		allowOutside(true);
		expect(await agentRefusal("cursor")).toBeUndefined();
	});

	it("refuses it under EDS_CONFINED_ONLY=1 even with the flag", async () => {
		allowOutside(true);
		process.env.EDS_CONFINED_ONLY = "1";
		expect(await agentRefusal("cursor")).toContain("EDS_CONFINED_ONLY=1 allows only");
	});

	it("runs an agent that stays inside", async () => {
		expect(await agentRefusal("ollama")).toBeUndefined();
	});
});
