import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Repository root. */
export const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/**
 * The server's import aliases, for tests that bundle a module with esbuild (to replace some of its
 * imports with literal mocks). `cloudflare:workers` is the Worker runtime module; tests get a stub.
 */
export const alias = {
	"~": join(root, "app"),
	"#lib": join(root, "server/lib"),
	"#db": join(root, "server/db"),
	"#handlers": join(root, "server/handlers"),
	"#plugins": join(root, "server/generated/plugins"),
	"cloudflare:workers": join(root, "tests/unit/helpers/cloudflare-workers.mjs"),
	"nitropack/runtime": join(root, "tests/unit/helpers/nitropack-runtime.mjs"),
	// App packages reach the system through the SDK's host facades (`export * from "#lib/..."`); bundle the module itself.
	"@mailflare/plugin-sdk/host": join(root, "server"),
	// Package routes keep upstream's Next.js imports.
	"next/server": join(root, "server/lib/http/next-compat"),
	"next/headers": join(root, "server/lib/http/next-compat"),
};

const aliasPattern = /^(~|#lib|#db|#handlers|#plugins|@mailflare\/plugin-sdk\/host)(\/.*)?$|^cloudflare:workers$|^nitropack\/runtime$|^next\/(server|headers)$/;

/**
 * esbuild plugin resolving the aliases above. A plugin rather than esbuild's `alias` option, because
 * `packages: "external"` would otherwise leave `#lib/...` imports external, and because tests pass
 * their own `alias` maps.
 */
/** The workspace packages (`@mailflare/plugin-*`), resolved through their package.json `exports` and bundled from source. */
function workspaceModule(specifier) {
	const match = specifier.match(/^@mailflare\/(plugin-[a-z0-9-]+)(\/.*)?$/);
	if (!match) return null;
	const directory = join(root, "packages", match[1]);
	let exportsMap;
	try {
		exportsMap = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).exports ?? {};
	} catch {
		return null;
	}
	const target = exportsMap[`.${match[2] ?? ""}`];
	return typeof target === "string" ? join(directory, target) : null;
}

export const aliasPlugin = {
	name: "mailflare-aliases",
	setup(builder) {
		builder.onResolve({ filter: /^@mailflare\/plugin-/ }, (args) => {
			if (args.path.startsWith("@mailflare/plugin-sdk/host/")) return undefined;
			const path = workspaceModule(args.path);
			return path ? { path } : undefined;
		});
		builder.onResolve({ filter: aliasPattern }, async (args) => {
			if (args.pluginData?.mailflareAlias) return undefined;
			const match = args.path.match(/^(~(?=\/|$)|#lib|#db|#handlers|#plugins|@mailflare\/plugin-sdk\/host|cloudflare:workers|nitropack\/runtime|next\/server|next\/headers)(.*)$/);
			const target = alias[match[1]] + (match[2] ?? "");
			const result = await builder.resolve(target, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { mailflareAlias: true } });
			return result.errors.length ? { errors: result.errors } : { path: result.path, external: result.external, namespace: result.namespace };
		});
	},
};
