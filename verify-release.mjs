import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = import.meta.dir;
const manifest = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const pkg = manifest(root);
assert.equal(Bun.version, pkg.engines.bun);
assert.equal(pkg.name, "@openrollclient/mcp");
const work = mkdtempSync(join(tmpdir(), "orc-mcp-check-"));
const run = (cwd, ...args) => {
  const result = Bun.spawnSync([process.execPath, ...args], {
    cwd, stdout: "inherit", stderr: "inherit", timeout: 120000,
  });
  assert.equal(result.exitCode, 0, args.join(" "));
};
const files = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => !entry.isDirectory())
  .map(entry => {
    assert(entry.isFile(), entry.name);
    return join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll("\\", "/");
  }).sort();
const outputs = dir => ["dist", "browser-dist"].flatMap(folder =>
  files(join(dir, folder)).map(file => folder + "/" + file)).sort();
try {
  for (const item of ["src", "browser", "tests", "tsconfig.json", "package.json", "README.md"]) {
    cpSync(join(root, item), join(work, item), { recursive: true });
  }
  const locked = existsSync(join(root, "bun.lock"));
  if (locked) cpSync(join(root, "bun.lock"), join(work, "bun.lock"));
  run(work, "install", "--ignore-scripts", ...(locked ? ["--frozen-lockfile"] : []));
  run(work, "run", "build");
  run(work, "run", "build:browser");
  run(work, "test", "tests");
  const expected = outputs(work);
  const compare = dir => {
    assert.deepEqual(outputs(dir), expected);
    for (const path of expected) {
      assert(readFileSync(join(work, path)).equals(readFileSync(join(dir, path))), "Drift in " + path);
    }
  };
  if (existsSync(join(root, "dist")) || existsSync(join(root, "browser-dist"))) compare(root);
  const archive = join(work, "release.tgz");
  if (Bun.argv.includes("--candidate")) {
    run(work, "pm", "pack", "--ignore-scripts", "--filename", archive);
  } else {
    const response = await fetch("https://registry.npmjs.org/@openrollclient%2fmcp/" + pkg.version);
    assert(response.ok, "Registry metadata unavailable");
    const info = await response.json();
    assert.equal(info.version, pkg.version);
    assert.equal(info.name, pkg.name);
    assert.equal(new URL(info.dist.tarball).origin, "https://registry.npmjs.org");
    const tar = await fetch(info.dist.tarball);
    assert(tar.ok);
    const bytes = Buffer.from(await tar.arrayBuffer());
    const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    assert.equal(integrity, info.dist.integrity);
    console.log(pkg.name, pkg.version, integrity);
    writeFileSync(archive, bytes);
  }
  const contents = Bun.spawnSync(["tar", "-tzf", archive]);
  assert.equal(contents.exitCode, 0, contents.stderr.toString());
  const allowed = [...expected, "README.md", "package.json"].sort();
  assert.deepEqual(contents.stdout.toString().trim().split(/\r?\n/).sort(), allowed.map(path => "package/" + path));
  const consumer = join(work, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, dependencies: {
    [pkg.name]: "file:../release.tgz",
  }}));
  run(consumer, "install", "--ignore-scripts");
  const installed = join(consumer, "node_modules", pkg.name);
  for (const key of ["name", "version", "dependencies", "bin", "exports", "engines"]) {
    assert.deepEqual(manifest(installed)[key], pkg[key], key);
  }
  assert.deepEqual(files(installed).filter(path => path !== ".bun-tag" && !path.startsWith("node_modules/")),
    [...expected, "README.md", "package.json"].sort());
  compare(installed);
  // Exercise the same comparator on a disposable copy, never on Bun's install cache.
  const probe = join(work, "negative");
  for (const folder of ["dist", "browser-dist"]) {
    cpSync(join(installed, folder), join(probe, folder), { recursive: true });
  }
  compare(probe);
  for (const path of ["dist/src/server.js", "browser-dist/worker.js"]) {
    writeFileSync(join(probe, path), "stale");
    assert.throws(() => compare(probe), { message: "Drift in " + path });
    cpSync(join(installed, path), join(probe, path));
  }
  const extension = JSON.parse(readFileSync(join(installed, "browser-dist/manifest.json"), "utf8"));
  assert.equal(extension.version, pkg.version);
  assert.deepEqual(extension.host_permissions, ["https://openrollclient.com/*"]);
  run(consumer, join(installed, manifest(installed).bin["orc-mcp"]), "--help");
  // Only the fixture helpers use the source protocol constants. The broker and proxy must resolve from npm.
  cpSync(join(work, "tests/e2e"), join(consumer, "tests/e2e"), { recursive: true });
  mkdirSync(join(consumer, "src"));
  cpSync(join(work, "src/protocol.ts"), join(consumer, "src/protocol.ts"));
  const suite = Bun.spawnSync([process.execPath, "test", "./tests/e2e/modern.test.ts"], {
    cwd: consumer, stdout: "inherit", stderr: "inherit", timeout: 60000,
    env: { ...process.env, ORC_MCP_INSTALLED_TEST: "1" },
  });
  assert.equal(suite.exitCode, 0);
  console.log("MCP parity passed", expected.length, "files");
} finally {
  rmSync(work, { recursive: true, force: true });
}
