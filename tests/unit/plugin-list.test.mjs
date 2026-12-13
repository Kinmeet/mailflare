import assert from "node:assert/strict";
import { test } from "vitest";
import { dependencyMap, importViolation, parseListFile, patchesGlobals, satisfies, selectPlugins, validateCatalog } from "../../scripts/resolve-plugins-utils.mjs";

const catalog = [
	{ id: "tracking", legacy: true, requires: [], mailflare: ">=0.1.0 <9.0.0" },
	{ id: "aws", legacy: false, requires: [] },
	{ id: "ses", legacy: true, requires: ["aws"] },
	{ id: "extra", legacy: false, requires: [] },
];
const select = (options) => selectPlugins({ catalog, coreVersion: "1.0.0", list: null, preset: undefined, ...options });

test("version ranges", () => {
	assert.equal(satisfies("1.2.3", ">=1.0.0 <2.0.0"), true);
	assert.equal(satisfies("2.0.0", ">=1.0.0 <2.0.0"), false);
	assert.equal(satisfies("1.2.3", "1.2.3"), true);
	assert.throws(() => satisfies("1.2.3", "bogus"), /Unsupported/);
	assert.equal(satisfies("1.9.0", "^1.2.0"), true);
	assert.equal(satisfies("2.0.0", "^1.2.0"), false);
	assert.equal(satisfies("1.1.9", "^1.2.0"), false);
	assert.equal(satisfies("0.6.5", "^0.6.0"), true);
	assert.equal(satisfies("0.7.0", "^0.6.0"), false);
	assert.equal(satisfies("1.2.9", "~1.2.0"), true);
	assert.equal(satisfies("1.3.0", "~1.2.0"), false);
	assert.equal(satisfies("9.9.9", undefined), true, "a missing range is compatible");
	assert.equal(satisfies("9.9.9", "*"), true);
});

test("without a list everything is built, so nothing the admin chose can disappear", () => {
	assert.deepEqual(select({}).ids, ["tracking", "aws", "ses", "extra"]);
	assert.deepEqual(select({ list: { plugins: [] } }).ids, ["tracking", "aws", "ses", "extra"]);
});

test("the legacy preset builds the former core features only", () => {
	assert.throws(() => select({ preset: "legacy" }), /ses requires aws/);
	const simple = catalog.map((plugin) => ({ ...plugin, requires: [] }));
	assert.deepEqual(selectPlugins({ catalog: simple, list: null, preset: "legacy", coreVersion: "1.0.0" }).ids, ["tracking", "ses"]);
});

test("presets", () => {
	assert.deepEqual(select({ preset: "full" }).ids, ["tracking", "aws", "ses", "extra"]);
	// A preset decides the build on its own: the plugins in mailflare.config.json apply only when no preset is set.
	assert.deepEqual(select({ preset: "minimal", list: { plugins: ["extra"] } }).ids, []);
	assert.deepEqual(select({ list: { plugins: ["extra"] } }).ids, ["extra"]);
	assert.throws(() => select({ preset: "bogus" }), /Unknown plugin preset/);
});

test("a plugin list builds exactly those plugins, and an unknown id only warns", () => {
	const list = { plugins: ["gone", "aws", "ses", "extra"] };
	const { ids, warnings } = select({ list });
	assert.deepEqual(ids, ["aws", "ses", "extra"]);
	assert.equal(warnings.length, 1);
	assert.deepEqual(select({ list: { plugins: ["typo"] } }).ids, []);
});

test("incompatible plugins fail the build", () => {
	assert.throws(() => selectPlugins({ catalog, preset: "full", list: null, coreVersion: "9.0.0" }), /supports Mailflare/);
});

test("list file parsing", () => {
	assert.deepEqual(parseListFile("{}"), { plugins: [], entries: [] });
	assert.deepEqual(parseListFile('{"plugins":{}}'), { plugins: [], entries: [] });
	assert.deepEqual(parseListFile('{"plugins":[]}'), { plugins: [], entries: [] });
	assert.equal(parseListFile('{"entry":"app-drive"}').entry, "app-drive");
	assert.throws(() => parseListFile("[]"));
	assert.throws(() => parseListFile('{"plugins":"x"}'));
});

test("import guard", () => {
	const options = { dependencies: ["zod", "@scope/pkg"], inside: true };
	assert.equal(importViolation("./a", options), null);
	assert.equal(importViolation("zod/v4", options), null);
	assert.equal(importViolation("@scope/pkg/x", options), null);
	assert.equal(importViolation("@mailflare/plugin-sdk/ui", options), null);
	assert.match(importViolation("../../x", { ...options, inside: false }), /outside/);
	assert.match(importViolation("#db", options), /core code/);
	assert.match(importViolation("cloudflare:workers", options), /bindings/);
	assert.match(importViolation("left-pad", options), /not one of its dependencies/);
	assert.equal(patchesGlobals("globalThis.fetch = x"), true);
	assert.equal(patchesGlobals("Response.prototype.json = x"), true);
	assert.equal(patchesGlobals("if (globalThis.fetch === x) {}"), false);
});

const available = [
	{ id: "tracking", name: "Tracking", kind: "feature", requires: [] },
	{ id: "aws", name: "AWS", kind: "provider", requires: [] },
	{ id: "ses", name: "SES", kind: "sending", requires: ["aws"] },
];
const used = (...ids) => new Map(ids.map((id) => [id, { used: true, reason: `${id} in use` }]));

const apps = [
	{ id: "app-email", kind: "app", legacy: true, required: true, version: "1.0.0", requires: [], uses: { "app-contacts": "^1.0.0" } },
	{ id: "app-contacts", kind: "app", legacy: true, version: "1.0.0", requires: [] },
	{ id: "app-calendar", kind: "app", legacy: true, version: "1.2.0", requires: [], uses: { "app-email": "^2.0.0" } },
	{ id: "app-booking", kind: "app", legacy: true, version: "1.0.0", requires: { "app-calendar": "^1.0.0", "app-email": "^1.0.0" } },
	{ id: "app-calls", kind: "app", legacy: false, version: "1.0.0", requires: [] },
	{ id: "send-resend", kind: "provider", legacy: true, version: "1.0.0", requires: { "app-email": "^1.0.0" } },
];
const selectApps = (options) => selectPlugins({ catalog: apps, coreVersion: "1.0.0", list: null, preset: undefined, ...options });

test("dependencies are a list of ids or a map of ranges", () => {
	assert.deepEqual(dependencyMap(["a"]), { a: "*" });
	assert.deepEqual(dependencyMap({ a: "^1.0.0" }), { a: "^1.0.0" });
	assert.deepEqual(dependencyMap(undefined), {});
	assert.throws(() => dependencyMap("a"), /list of ids/);
	assert.throws(() => dependencyMap({ a: 1 }), /list of ids/);
});

test("an app may only require other apps, and hard dependencies have no cycle", () => {
	assert.throws(() => validateCatalog([{ id: "app-x", kind: "app", requires: ["send"] }, { id: "send", kind: "provider", requires: [] }]), /app may only require other apps/);
	assert.throws(() => validateCatalog([{ id: "a", kind: "app", requires: ["b"] }, { id: "b", kind: "app", requires: ["a"] }]), /cycle: a -> b -> a|cycle: b -> a -> b/);
	assert.throws(() => validateCatalog([{ id: "a", kind: "app", requires: ["ghost"] }]), /not a known plugin/);
	assert.doesNotThrow(() => validateCatalog(apps));
	assert.deepEqual(validateCatalog([{ id: "p", kind: "provider", requires: ["a"] }, { id: "a", kind: "app", requires: [] }]), undefined, "a plugin may require an app");
});

test("a build needs an app, and the smallest build gets the first one", () => {
	assert.deepEqual(selectApps({ preset: "minimal" }).ids, ["app-email"]);
	// A provider alone is not a build: with no app the build fails (its own requirement on Email is dropped here so that rule is the one that fires).
	const noApps = apps.map((app) => ({ ...app, required: false, legacy: false, ...(app.kind === "provider" ? { requires: [] } : {}) }));
	assert.throws(() => selectPlugins({ catalog: noApps, list: { plugins: ["send-resend"] }, coreVersion: "1.0.0" }), /at least one app/);
	// And a provider that needs the Email app fails on that first.
	assert.throws(() => selectPlugins({ catalog: apps.map((app) => ({ ...app, required: false, legacy: false })), list: { plugins: ["send-resend"] }, coreVersion: "1.0.0" }), /send-resend requires app-email/);
});

test("the Email app is optional, but a build needs a mail provider that can send", () => {
	const catalog = [
		{ id: "app-email", kind: "app", requires: [], app: { order: 10, href: "/inbox", labelKey: "a", icon: "I", routes: [], pages: [] } },
		{ id: "app-calendar", kind: "app", requires: [], app: { order: 20, href: "/calendar", labelKey: "b", icon: "C", routes: [], pages: [] } },
		{ id: "email-smtp", kind: "provider", requires: [], uses: { "app-email": "*" }, sends: true },
		{ id: "email-imap", kind: "provider", requires: [], uses: { "app-email": "*" } },
	];
	// A calendar-only build works as long as a provider can send system mail.
	assert.deepEqual(selectPlugins({ catalog, list: { plugins: ["app-calendar", "email-smtp"] }, coreVersion: "1.0.0" }).ids, ["app-calendar", "email-smtp"]);
	assert.throws(() => selectPlugins({ catalog, list: { plugins: ["app-calendar", "email-imap"] }, coreVersion: "1.0.0" }), /at least one mail provider/);
	assert.deepEqual(selectPlugins({ catalog, preset: "minimal", coreVersion: "1.0.0" }).ids, ["app-email", "email-smtp"]);
});

test("version ranges between items fail the build naming both sides, soft ones only warn", () => {
	const old = apps.map((app) => (app.id === "app-email" ? { ...app, version: "0.9.0" } : app));
	assert.throws(() => selectPlugins({ catalog: old, preset: "full", coreVersion: "1.0.0" }), /app-booking needs app-email \^1\.0\.0; this build has 0\.9\.0/);
	const { warnings } = selectApps({ preset: "full" });
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /app-calendar works better with app-email \^2\.0\.0/);
});

test("a hard range on the system fails the build", () => {
	assert.throws(() => selectPlugins({ catalog: [{ id: "app-email", kind: "app", required: true, mailflare: "^2.0.0", requires: [] }], preset: "full", coreVersion: "1.0.0" }), /supports Mailflare \^2\.0\.0, not 1\.0\.0/);
});
