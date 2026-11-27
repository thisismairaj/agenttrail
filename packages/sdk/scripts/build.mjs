// Builds the publishable package in dist/: compiled ESM, .d.ts files, README, LICENSE and a package.json
// derived from ../package.json. Inside this repo the workspace keeps importing src/ directly, so the
// collector, its Docker build and the tests never need a build step.
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const source = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

rmSync(dist, { recursive: true, force: true });
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
execFileSync(process.execPath, [tsc, "-p", join(root, "tsconfig.build.json")], { stdio: "inherit" });

const { publish } = source;
const pkg = {
  name: source.name,
  version: source.version,
  description: source.description,
  license: source.license,
  type: "module",
  main: "./index.js",
  types: "./index.d.ts",
  exports: { ".": { types: "./index.d.ts", import: "./index.js" }, "./package.json": "./package.json" },
  files: ["*.js", "*.d.ts", "README.md", "LICENSE"],
  sideEffects: false,
  ...publish,
  peerDependencies: source.peerDependencies,
};
writeFileSync(join(dist, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
for (const f of ["README.md", "LICENSE"]) copyFileSync(join(root, f), join(dist, f));
console.log(`built ${pkg.name}@${pkg.version} in dist/`);
