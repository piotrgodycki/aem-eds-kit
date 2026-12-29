import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { isInside } from "../inside.js";

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".avif": "image/avif",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ico": "image/x-icon",
};

interface VirtualRoute {
	/** Text, or bytes for an image passed through from the site. */
	body: string | Buffer;
	type: string;
}

interface PreviewServer {
	url: string;
	port: number;
	/** Push a reload to all connected browsers (live reload). */
	reload: () => void;
	close: () => Promise<void>;
}

/** Signature route so another `eds` run can detect a live preview server. */
const PING_ROUTE = "/__eds_ping";
/** Server-Sent Events route the harness subscribes to for live reload. */
const EVENTS_ROUTE = "/__eds_events";

/** The names this computer's own browser uses; another one means DNS rebinding. */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function decodedPath(url: string): string | null {
	try {
		return decodeURIComponent(url.split("?")[0]);
	} catch {
		return null;
	}
}

/**
 * The file a URL path names in the project, or null when the preview must not
 * serve it. A block's code runs in this origin, so hidden files (.env, .git)
 * and keys stay out of its reach, as they do for the agent that wrote it.
 */
function servableFile(root: string, urlPath: string): string | null {
	if (urlPath.includes("\0")) return null;
	const isSecret = (file: string) => /(^|[\\/])\./.test(file) || /\.(pem|key)$/i.test(file);
	const file = path.join(root, urlPath);
	// The name first, so no path from outside reaches the disk, then where its links lead.
	if (isSecret(urlPath) || !file.startsWith(root + path.sep)) return null;
	if (!isInside(root, file)) return null;
	// A link in the project may be named like any file and lead to a secret.
	if (existsSync(file) && isSecret(path.relative(realpathSync(root), realpathSync(file))))
		return null;
	return file;
}

/**
 * Serve `root` as static files, plus a set of in-memory virtual routes (the
 * generated harness HTML: no files are written to the user's project).
 * Tries `port`, falling back to the next few ports if taken.
 */
export function startServer(
	root: string,
	routes: Record<string, VirtualRoute>,
	port: number,
	host = "127.0.0.1",
	/**
	 * Optional per-request handler, checked after the fixed `routes` and before
	 * static files. Lets callers compute routes on the fly (e.g. the gallery
	 * re-enumerates blocks each request, so new ones appear on reload).
	 */
	dynamic?: (urlPath: string) => Promise<VirtualRoute | undefined> | VirtualRoute | undefined,
): Promise<PreviewServer> {
	const resolvedRoot = path.resolve(root);
	const clients = new Set<http.ServerResponse>();

	const server = http.createServer(async (req, res) => {
		if (!LOCAL_HOSTS.has((req.headers.host ?? "").replace(/:\d+$/, ""))) {
			res.writeHead(403, { "content-type": "text/plain" });
			res.end("Forbidden host");
			return;
		}
		const urlPath = decodedPath(req.url ?? "/");
		if (urlPath === null) {
			res.writeHead(400, { "content-type": "text/plain" });
			res.end("Bad URL");
			return;
		}

		// Ping: lets another `eds` run detect an already-running preview server.
		if (urlPath === PING_ROUTE) {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ eds: true }));
			return;
		}

		// Live-reload event stream (SSE).
		if (urlPath === EVENTS_ROUTE) {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
			});
			res.write(": connected\n\n");
			clients.add(res);
			req.on("close", () => clients.delete(res));
			return;
		}

		const route = routes[urlPath];
		if (route) {
			res.writeHead(200, { "content-type": route.type });
			res.end(route.body);
			return;
		}

		// Dynamic (computed) route, if the caller provided a handler.
		if (dynamic) {
			try {
				const dyn = await dynamic(urlPath);
				if (dyn) {
					res.writeHead(200, { "content-type": dyn.type });
					res.end(dyn.body);
					return;
				}
			} catch (err) {
				res.writeHead(500, { "content-type": "text/plain" });
				res.end(`Preview error: ${err instanceof Error ? err.message : String(err)}`);
				return;
			}
		}

		const filePath = servableFile(resolvedRoot, urlPath);
		if (!filePath) {
			res.writeHead(403);
			res.end("Forbidden");
			return;
		}
		if (!existsSync(filePath) || !statSync(filePath).isFile()) {
			res.writeHead(404, { "content-type": "text/plain" });
			res.end(`Not found: ${urlPath}`);
			return;
		}
		res.writeHead(200, {
			"content-type": MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
		});
		createReadStream(filePath).pipe(res);
	});

	return new Promise((resolve, reject) => {
		let attempts = 0;
		const tryListen = (p: number) => {
			server.once("error", (err: NodeJS.ErrnoException) => {
				if (err.code === "EADDRINUSE" && attempts < 10) {
					attempts++;
					tryListen(p + 1);
				} else {
					reject(err);
				}
			});
			server.listen(p, host, () => {
				resolve({
					url: `http://${host}:${p}/`,
					port: p,
					reload: () => {
						for (const c of clients) c.write("data: reload\n\n");
					},
					close: () =>
						new Promise<void>((res) => {
							for (const c of clients) c.end();
							server.close(() => res());
						}),
				});
			});
		};
		tryListen(port);
	});
}
