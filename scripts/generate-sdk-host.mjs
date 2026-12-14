#!/usr/bin/env node
/**
 * The plugin SDK's `host` surface: what an app may take from the system (upstream's scripts/generate-sdk-host.mjs).
 *
 * `packages/plugin-sdk/host-surface.json` is upstream's list, kept as it is. For each entry that is a server module in
 * this repository, this writes a one-line facade `packages/plugin-sdk/src/host/<path>.ts`, so app code ported from
 * upstream keeps its `@mailflare/plugin-sdk/host/<path>` imports. Upstream paths map as port.mjs maps them
 * (`lib/` -> `#lib/`, `db` -> `#db`, `app/api/` -> `#handlers/api/`). React components, hooks and pages have no
 * counterpart here (the app layers carry Vue instead), and modules the fork has not ported yet get no facade; both are
 * listed. The facades are generated (gitignored) and rewritten by `bun run prepare:gen`.
 *
 * Fork-only: `host-surface.fork.json` lists the system modules the fork's own features add to the surface (shared drives,
 * groups, account kinds and so on), so an app that moves into its package keeps reaching them through the SDK too.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sdk = join(root, "packages", "plugin-sdk");
const hostDir = join(sdk, "src", "host");

/** Upstream module path -> [alias, directory in this repository]. */
const MAP = [
	["lib/", "#lib/", "server/lib/"],
	["db/", "#db/", "server/db/"],
	["app/api/", "#handlers/api/", "server/handlers/api/"],
];

function target(path) {
	if (path === "db") return { specifier: "#db", base: "server/db/index" };
	const match = MAP.find(([prefix]) => path.startsWith(prefix));
	if (!match) return null;
	const rest = path.slice(match[0].length);
	return { specifier: match[1] + rest, base: match[2] + rest };
}

function resolveFile(base) {
	return ["", ".ts", "/index.ts", ".d.ts"].map((suffix) => join(root, base + suffix)).find((file) => existsSync(file) && statSync(file).isFile()) ?? null;
}

/** `export default` anywhere (or a re-exported default) means the facade must forward it. */
const hasDefault = (file) => /\bexport\s+default\b|\bas\s+default\b/.test(readFileSync(file, "utf8"));

const forkSurface = join(sdk, "host-surface.fork.json");
const surface = [...new Set([...JSON.parse(readFileSync(join(sdk, "host-surface.json"), "utf8")), ...(existsSync(forkSurface) ? JSON.parse(readFileSync(forkSurface, "utf8")) : [])])];
rmSync(hostDir, { recursive: true, force: true });
const written = [];
const browserOnly = [];
const missing = [];
for (const path of surface) {
	const found = target(path);
	if (!found) {
		browserOnly.push(path);
		continue;
	}
	const file = resolveFile(found.base);
	if (!file) {
		missing.push(path);
		continue;
	}
	const facade = join(hostDir, `${path}.ts`);
	mkdirSync(dirname(facade), { recursive: true });
	const typesOnly = file.endsWith(".d.ts");
	const lines = ["// Written by scripts/generate-sdk-host.mjs from host-surface.json. Do not edit."];
	lines.push(typesOnly ? `export type * from "${found.specifier}";` : `export * from "${found.specifier}";`);
	if (!typesOnly && hasDefault(file)) lines.push(`export { default } from "${found.specifier}";`);
	writeFileSync(facade, `${lines.join("\n")}\n`);
	written.push(path);
}
console.log(`SDK host surface: ${written.length} of ${surface.length} modules (${browserOnly.length} browser-only, ${missing.length} not in this repository yet)`);
if (process.argv.includes("--verbose")) for (const path of missing) console.log(`  not here yet: ${path}`);
