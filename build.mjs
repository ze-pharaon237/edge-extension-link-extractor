// Builds the extension into OUT_DIR (default ./dist):
//   - one self-contained esbuild bundle per entry point (no import at runtime,
//     so the same format works for the service worker, pages and content scripts);
//   - copies public/ (icons), the HTML pages and the CSS;
//   - writes manifest.json with the version from package.json.
import { build } from "esbuild";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.dirname(new URL(import.meta.url).pathname);
const src = path.join(root, "src");
const outDir = path.resolve(root, process.env.OUT_DIR || "./dist");

const log = (msg) => console.log(`[build] ${msg}`);

// Safety: OUT_DIR is wiped before each build, so it must be a dedicated folder
if (outDir === root || root.startsWith(outDir + path.sep) || outDir === path.parse(outDir).root) {
  console.error(`[build] refusing to use OUT_DIR=${outDir}: it would wipe the project`);
  process.exit(1);
}

// Entry points: source file -> output file (relative to OUT_DIR)
const entries = {
  "background/index.ts": "background.js",
  "popup/popup.tsx": "popup/popup.js",
  "options/options.tsx": "options/options.js",
  "window/window.tsx": "window/window.js",
  // module content scripts (path = the module's `contentScript`)
  "modules/datanodes/content.ts": "modules/datanodes/content.js",
};

// Static files: source (relative to src/) -> destination (relative to OUT_DIR)
const statics = {
  "popup/popup.html": "popup/popup.html",
  "options/options.html": "options/options.html",
  "window/window.html": "window/window.html",
  "ui/theme.css": "ui/theme.css",
  "ui/popup.css": "ui/popup.css",
};

const started = Date.now();
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
log(`version ${pkg.version} -> ${outDir}`);

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  entryPoints: Object.entries(entries).map(([input, output]) => ({
    in: path.join(src, input),
    out: output.replace(/\.js$/, ""),
  })),
  outdir: outDir,
  bundle: true,
  format: "iife",
  target: "chrome120",
  jsx: "automatic",
  jsxImportSource: "preact",
  sourcemap: "linked",
  logLevel: "warning",
  define: { __VERSION__: JSON.stringify(pkg.version) },
});
log(`bundled ${Object.keys(entries).length} entry points`);

for (const [from, to] of Object.entries(statics)) {
  await mkdir(path.dirname(path.join(outDir, to)), { recursive: true });
  await cp(path.join(src, from), path.join(outDir, to));
}
await cp(path.join(root, "public"), outDir, { recursive: true });
log(`copied ${Object.keys(statics).length} static files + public/ (${(await readdir(path.join(root, "public"))).join(", ")})`);

const manifest = JSON.parse(await readFile(path.join(src, "manifest.json"), "utf8"));
manifest.version = pkg.version;
await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

log(`done in ${Date.now() - started} ms`);
