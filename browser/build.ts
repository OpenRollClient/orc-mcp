import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

function developmentOrigin(args: readonly string[]): string {
  if (!args.length) return "";
  const [flag, value] = args;
  if (args.length !== 2 || flag !== "--dev-origin" || !value)
    throw new Error("Use --dev-origin http://localhost:<port>");
  const url = new URL(value);
  if (url.protocol !== "http:" || url.hostname !== "localhost" || value !== url.origin)
    throw new Error("Use --dev-origin http://localhost:<port>");
  return url.origin;
}

const origin = developmentOrigin(Bun.argv.slice(2));
const outdir = resolve(import.meta.dir, origin ? "../browser-dist-dev" : "../browser-dist");
const build = await Bun.build({
  entrypoints: ["content.ts", "popup.ts", "worker.ts"].map((entry) => resolve(import.meta.dir, entry)),
  define: { __ORC_BROWSER_DEV_ORIGIN__: JSON.stringify(origin) },
  format: "iife",
  outdir,
  target: "browser",
});

if (!build.success) {
  for (const entry of build.logs) console.error(entry);
  process.exit(1);
}

await mkdir(outdir, { recursive: true });
await Promise.all(
  ["popup.html", "popup.css"].map((file) => copyFile(resolve(import.meta.dir, file), resolve(outdir, file))),
);
const manifest = await Bun.file(resolve(import.meta.dir, "manifest.json")).json();
if (origin) {
  manifest.name += " (Development)";
  manifest.host_permissions.push("http://localhost/*");
}
await Bun.write(resolve(outdir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.error(outdir);
