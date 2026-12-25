import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/** Repo-relative path of the shared image fallback helper. */
export const IMAGE_FALLBACK_JS_PATH = "scripts/image-fallback.js";

/** Repo-relative path of the image shown in place of a missing or broken one. */
const PLACEHOLDER_PATH = "images/placeholder.svg";

const IMAGE_FALLBACK_JS = `// Shared by blocks that show images, so a missing or broken image shows
// /${PLACEHOLDER_PATH} instead of an empty gap. Replace that file to change the look.
const FALLBACK_SRC = \`\${window.hlx?.codeBasePath ?? ''}/${PLACEHOLDER_PATH}\`;

/**
 * A picture holding the placeholder, for a block whose author left the image out.
 * @param {string} [alt=''] Alt text. Empty by default, since the placeholder is decorative.
 * @returns {HTMLPictureElement} The picture.
 */
export function placeholderPicture(alt = '') {
  const picture = document.createElement('picture');
  const img = document.createElement('img');
  img.src = FALLBACK_SRC;
  img.alt = alt;
  img.loading = 'lazy';
  picture.append(img);
  return picture;
}

function showFallback(img) {
  // The picture's sources would keep winning over img.src, so they go first.
  img.closest('picture')?.querySelectorAll('source').forEach((source) => source.remove());
  img.src = FALLBACK_SRC;
}

/**
 * Swaps every picture under \`root\` for the placeholder when its image fails to load.
 * @param {Element} root The block, or any element holding pictures.
 */
export function withImageFallback(root) {
  root.querySelectorAll('picture img').forEach((img) => {
    // An eager image can fail before the block is decorated, so check it now too.
    if (img.complete && img.currentSrc && img.naturalWidth === 0) {
      showFallback(img);
      return;
    }
    img.addEventListener('error', () => showFallback(img), { once: true });
  });
}
`;

export const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
  <rect width="1600" height="900" fill="#e8e8e8"/>
  <g fill="none" stroke="#b4b4b4" stroke-width="16" stroke-linejoin="round">
    <rect x="680" y="370" width="240" height="180" rx="16"/>
    <path d="M700 530l70-80 50 50 40-35 40 65"/>
  </g>
  <circle cx="860" cy="410" r="18" fill="#b4b4b4"/>
</svg>
`;

/**
 * Writes the helper and the placeholder image into the project, each only when it is
 * missing, so a project's own placeholder is never overwritten.
 * @returns The repo-relative paths written.
 */
export async function writeImageFallback(projectRoot: string): Promise<string[]> {
	const files: [string, string][] = [
		[IMAGE_FALLBACK_JS_PATH, IMAGE_FALLBACK_JS],
		[PLACEHOLDER_PATH, PLACEHOLDER_SVG],
	];
	const written: string[] = [];
	for (const [relative, content] of files) {
		const file = path.join(projectRoot, relative);
		if (existsSync(file)) continue;
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, content);
		written.push(relative);
	}
	return written;
}
