/** Tokens eds and its callers use, which nothing an agent steers has a reason to see. */
const TOKENS = [
	"DA_TOKEN",
	"EDS_ADMIN_TOKEN",
	"EDS_CDN_PURGE_KEY",
	"EDS_RUM_DOMAINKEY",
	"EDS_TRACKER_TOKEN",
	"FIGMA_OAUTH_TOKEN",
	"FIGMA_PAT",
	"FIGMA_TOKEN",
	"GH_TOKEN",
	"GITHUB_TOKEN",
	"NODE_AUTH_TOKEN",
	"NPM_TOKEN",
	"STUDIO_KEY",
];

/**
 * execa options for a child that can read its environment and runs on an agent's
 * terms: Codex (it has a shell) and the linters on files the agent wrote.
 */
export function withoutTokens(env: NodeJS.ProcessEnv = process.env) {
	const kept = Object.entries(env).filter(([name]) => !TOKENS.includes(name.toUpperCase()));
	return { env: Object.fromEntries(kept), extendEnv: false } as const;
}
