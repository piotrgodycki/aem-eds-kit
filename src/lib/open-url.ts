import path from "node:path";
import { onPath } from "./on-path.js";

/** Open a link in the default browser. The caller prints the link too, so a failure is silent. */
export async function openUrl(url: string): Promise<void> {
	try {
		const { execa } = await import("execa");
		if (process.platform === "win32") {
			// `start` exists only inside cmd.exe, which would read & in the URL as a command.
			const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
			await execa(path.join(system, "rundll32.exe"), ["url.dll,FileProtocolHandler", url]);
		} else {
			await execa(onPath(process.platform === "darwin" ? "open" : "xdg-open"), [url], {
				stdio: "ignore",
			});
		}
	} catch {}
}
