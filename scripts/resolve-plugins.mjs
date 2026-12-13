#!/usr/bin/env node
/**
 * Chooses the apps and plugins of this build, as upstream's scripts/resolve-plugins.mjs does, from the packages in this
 * repository only: the fork never downloads a plugin (docs/PORTING.md, "Apps and plugins").
 *
 * Inputs: packages/* with a "mailflare" field in package.json, `mailflare.config.json`, and the optional
 * MAILFLARE_PLUGINS_PRESET (minimal, full, legacy).
 *
 * Outputs:
 * - `resolvePlugins()` for nuxt.config.ts, which extends the Nuxt layer of every app in the build (an app left out
 *   brings no pages, components or handlers);
 * - run as a script (`bun run plugins:resolve`, part of `prepare:gen`): checks the import rules and writes
 *   `server/generated/plugins/` (alias `#plugins`, upstream's `src/plugins/generated*`), gitignored.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { dependencyMap, importViolation, orderByDependencies, parseListFile, patchesGlobals, PLUGIN_ORGANIZATION, schemaTableNames, selectPlugins, validateListVersions, validateOwnedTables, validateSdkRanges } from "./resolve-plugins-utils.mjs";

const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Every package under packages/ whose package.json has a `mailflare` manifest. */
export function readCatalog(root = defaultRoot) {
	const packagesDir = join(root, "packages");
	if (!existsSync(packagesDir)) return [];
	const seen = new Map();
	return readdirSync(packagesDir).sort().flatMap((directory) => {
		const manifest = join(packagesDir, directory, "package.json");
		if (!existsSync(manifest)) return [];
		const pkg = readJson(manifest);
		if (!pkg.mailflare) return [];
		if (seen.has(pkg.mailflare.id)) throw new Error(`Plugin ${pkg.mailflare.id} is in both packages/${seen.get(pkg.mailflare.id)} and packages/${directory}`);
		seen.set(pkg.mailflare.id, directory);
		return [{
			...pkg.mailflare,
			package: pkg.name,
			version: pkg.version,
			directory: join(packagesDir, directory),
			dependencies: Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies }),
			layer: existsSync(join(packagesDir, directory, "nuxt.config.ts")),
		}];
	});
}

/** The parsed `mailflare.config.json`, or null when there is none or it cannot be read (then every plugin is built). */
function readList(root, warn) {
	const listPath = join(root, "mailflare.config.json");
	if (!existsSync(listPath)) return null;
	try {
		return parseListFile(readFileSync(listPath, "utf8"));
	} catch (error) {
		// An unreadable list builds everything rather than removing a feature.
		warn(`mailflare.config.json is unreadable, building every plugin: ${error.message}`);
		return null;
	}
}

/**
 * What this build contains. Synchronous and free of side effects, so nuxt.config.ts can call it.
 * `layers` are the directories of the selected packages that are Nuxt layers, in dependency order.
 */
export function resolvePlugins({ root = defaultRoot, env = process.env, warn = console.warn } = {}) {
	const catalog = readCatalog(root);
	validateOwnedTables(catalog, schemaTableNames(readFileSync(join(root, "server", "db", "schema", "index.ts"), "utf8")));
	const list = readList(root, warn);
	const coreVersion = readJson(join(root, "package.json")).version;
	validateSdkRanges(catalog, readJson(join(root, "packages", "plugin-sdk", "package.json")).version);
	// The fork builds only what is in packages/, so a version the list names must be the one in the repository.
	validateListVersions(catalog, list?.entries);
	const preset = env.MAILFLARE_PLUGINS_PRESET?.trim() || undefined;
	// D1 and R2 are the only database and storage, and stay in the system layer, so nothing is required by the environment.
	const { ids, warnings } = selectPlugins({ catalog, list, preset, coreVersion, required: [] });
	for (const warning of warnings) warn(warning);
	const selected = orderByDependencies(catalog.filter((plugin) => ids.includes(plugin.id)));
	const entry = list?.entry ?? "app-email";
	if (list?.entry && !selected.some((plugin) => plugin.id === entry && plugin.app)) warn(`"entry" in mailflare.config.json names "${entry}", which is not an app in this build; accounts open the default page`);
	return { catalog, ids, selected, entry, preset: preset ?? null, coreVersion, layers: selected.filter((plugin) => plugin.layer).map((plugin) => plugin.directory) };
}

/** The server entry of every package (`src/index.ts`), as upstream's guard checks it. Fails on a forbidden import. */
async function guardImports(root, plugin) {
	const { build } = await import("esbuild");
	const violations = [];
	const entries = [join(plugin.directory, "src", "index.ts")].filter((file) => existsSync(file));
	if (!entries.length) return;
	const coreDependencies = plugin.kind === "app" ? Object.keys(readJson(join(root, "package.json")).dependencies ?? {}) : [];
	await build({
		entryPoints: entries,
		bundle: true,
		write: false,
		outdir: join(plugin.directory, ".guard"),
		logLevel: "silent",
		// The plugin's own tsconfig must not map paths into core.
		tsconfigRaw: "{}",
		plugins: [{
			name: "import-guard",
			setup(builder) {
				builder.onResolve({ filter: /.*/ }, (args) => {
					if (args.kind === "entry-point") return null;
					const local = args.path.startsWith(".") || args.path.startsWith("/");
					const inside = local && !relative(plugin.directory, resolve(args.resolveDir, args.path)).split(sep).includes("..");
					const reason = importViolation(args.path, { dependencies: plugin.dependencies, inside, app: plugin.kind === "app", coreDependencies, isolated: !!plugin.isolated, own: plugin.package });
					if (reason) violations.push(`${relative(root, args.importer)}: "${args.path}" ${reason}`);
					return local && !reason ? null : { external: true };
				});
				builder.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, (args) => {
					if (patchesGlobals(readFileSync(args.path, "utf8"))) violations.push(`${relative(root, args.path)}: patches a global`);
					return null;
				});
			},
		}],
	});
	if (violations.length) throw new Error(`Plugin ${plugin.id} breaks the import rules:\n  ${violations.join("\n  ")}`);
}

const identifier = (id) => id.replace(/-(\w)/g, (_, letter) => letter.toUpperCase()).replace(/^\w/, (letter) => `plugin${letter.toUpperCase()}`);

/** Writes `server/generated/plugins/`: the definitions of the plugins in the build and the catalog of every plugin. */
export async function writeGenerated(root = defaultRoot) {
	const { catalog, ids, selected, entry, preset, coreVersion } = resolvePlugins({ root });
	for (const plugin of selected) await guardImports(root, plugin);
	const output = join(root, "server", "generated", "plugins");
	mkdirSync(output, { recursive: true });
	writeFileSync(join(output, "generated.ts"), `// Written by scripts/resolve-plugins.mjs. Server only.
import type { PluginDefinition } from "@mailflare/plugin-sdk";
${selected.map((plugin) => `import ${identifier(plugin.id)} from "${plugin.package}";\n`).join("")}
export const plugins: PluginDefinition[] = [${selected.map((plugin) => identifier(plugin.id)).join(", ")}];
`);
	const available = catalog.map(({ directory, sends, id, tables, files, isolated, sdk, cleanupBlocked, dataRemoval, name, description, version, kind, legacy, required, requires, uses, mailflare, capabilities, driver, app }) => {
		const requiresMap = dependencyMap(requires, `${id} requires`);
		const usesMap = dependencyMap(uses, `${id} uses`);
		return {
			...(driver ? { driver } : {}),
			...(app ? { app } : {}),
			...(sends ? { sends: true } : {}),
			...(tables?.length ? { tables } : {}),
			...(files?.length ? { files } : {}),
			...(isolated ? { isolated: true } : {}),
			...(sdk ? { sdk } : {}),
			...(cleanupBlocked ? { cleanupBlocked } : {}),
			...(dataRemoval ? { dataRemoval } : {}),
			package: relative(join(root, "packages"), directory),
			id,
			name,
			description: description ?? null,
			version,
			kind: kind ?? "feature",
			legacy: !!legacy,
			required: !!required,
			mailflare: mailflare ?? null,
			requires: Object.keys(requiresMap),
			requiresRanges: requiresMap,
			uses: Object.keys(usesMap),
			usesRanges: usesMap,
			capabilities: capabilities ?? [],
		};
	});
	const buildId = createHash("sha256").update(JSON.stringify([coreVersion, ids, available.map((plugin) => [plugin.id, plugin.version])])).digest("hex").slice(0, 16);
	writeFileSync(join(output, "catalog.json"), `${JSON.stringify({ buildId, coreVersion, organization: PLUGIN_ORGANIZATION, preset, entry, included: ids, available }, null, "\t")}\n`);
	console.log(`Plugins in this build: ${ids.join(", ") || "none"}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	writeGenerated().catch((error) => {
		console.error(error.message);
		process.exit(1);
	});
}
