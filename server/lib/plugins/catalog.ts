import catalogJson from "#plugins/catalog.json";
import type { PluginCatalog } from "./list-types";

/**
 * The plugins this build knows and the ones it includes, written by scripts/resolve-plugins.mjs. Upstream exports it
 * from `sync.ts`, which also commits `mailflare.config.json` to the installation's repository; the fork does not port
 * that (Workers Builds builds what is committed), so the catalog has its own module.
 */
export const catalog = catalogJson as unknown as PluginCatalog;
