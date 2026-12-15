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
	// The default deployment's brand, as nuxt.config.ts chooses it without MAILFLARE_DEPLOYMENT.
	"#brand": join(root, "brands/flytower"),
	"cloudflare:workers": join(root, "tests/unit/helpers/cloudflare-workers.mjs"),
	"nitropack/runtime": join(root, "tests/unit/helpers/nitropack-runtime.mjs"),
	"next/server": join(root, "server/lib/http/next-compat.ts"),
	"next/headers": join(root, "server/lib/http/next-compat.ts"),
};

/**
 * App packages reach the system through the SDK's host facades (packages/plugin-sdk/src/host, generated), which only
 * re-export #lib, #db and #handlers. Tests read them as those aliases, so a mock keyed `#lib/...` replaces the module
 * whichever way it is imported.
 */
const HOST = [["@mailflare/plugin-sdk/host/lib", "#lib"], ["@mailflare/plugin-sdk/host/db", "#db"], ["@mailflare/plugin-sdk/host/app/api", "#handlers/api"]];
export function fromHostFacade(path) {
	for (const [from, to] of HOST) if (path === from || path.startsWith(`${from}/`)) return to + path.slice(from.length);
	return null;
}

const aliasPattern = /^(~|#lib|#db|#handlers|#plugins|#brand)(\/.*)?$|^cloudflare:workers$|^nitropack\/runtime$|^next\/(?:server|headers)$/;

/**
 * esbuild plugin resolving the aliases above. A plugin rather than esbuild's `alias` option, because
 * `packages: "external"` would otherwise leave `#lib/...` imports external, and because tests pass
 * their own `alias` maps.
 */
export const aliasPlugin = {
	name: "mailflare-aliases",
	setup(builder) {
		builder.onResolve({ filter: /^@mailflare\/plugin-sdk\/host\// }, async (args) => {
			const path = fromHostFacade(args.path);
			if (!path) return undefined;
			const result = await builder.resolve(path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer });
			return result.errors.length ? { errors: result.errors } : { path: result.path, external: result.external, namespace: result.namespace };
		});
		// The app packages are bundled with the test rather than left external (`packages: "external"`), so a module a
		// test imports from a package and the same module reached through #plugins (registers, DAV areas) are one copy.
		builder.onResolve({ filter: /^@mailflare\/plugin-app-[\w-]+$/ }, (args) => ({ path: join(root, "packages", args.path.slice("@mailflare/".length), "src", "index.ts") }));
		builder.onResolve({ filter: aliasPattern }, async (args) => {
			if (args.pluginData?.mailflareAlias) return undefined;
			const match = args.path.match(/^(~(?=\/|$)|#lib|#db|#handlers|#plugins|#brand|cloudflare:workers|nitropack\/runtime|next\/server|next\/headers)(.*)$/);
			const target = alias[match[1]] + (match[2] ?? "");
			const result = await builder.resolve(target, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: { mailflareAlias: true } });
			return result.errors.length ? { errors: result.errors } : { path: result.path, external: result.external, namespace: result.namespace };
		});
	},
};
