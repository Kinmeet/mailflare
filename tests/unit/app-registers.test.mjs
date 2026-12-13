import assert from "node:assert/strict";
import { test } from "vitest";
import { loadApp } from "./helpers/real-db.mjs";

// The system side of the apps (server/lib/apps, server/lib/plugins/state) against the real migrations, with a fake
// build: Calendar offers a service, a job and an account event, Drive fails its event, Booking requires Calendar,
// Email is built and Contacts is not.
const generated = `
	const calls = (globalThis.__appRegisterCalls ??= []);
	export const plugins = [
		{ id: "app-calendar", version: "1.0.0", capabilities: [], registers: {
			services: { "calendar.v1": { name: "calendar" } },
			"app.jobs": [{ id: "reminders", name: "Reminders", schedule: "frequent", run: () => calls.push("calendar:job") }],
			"account.events": [{ id: "events", event: "user.deleted", handler: ({ userId }) => calls.push("calendar:" + userId) }],
		} },
		{ id: "app-drive", version: "1.0.0", capabilities: [], registers: {
			"account.events": [{ id: "files", event: "user.deleted", handler: () => { throw new Error("storage is down"); } }],
		} },
		{ id: "app-booking", version: "1.0.0", capabilities: [] },
		{ id: "app-email", version: "1.0.0", capabilities: [] },
	];
`;
const catalog = JSON.stringify({
	buildId: "test", coreVersion: "0.5.4", entry: "app-email", included: ["app-calendar", "app-drive", "app-booking", "app-email"],
	available: [
		{ id: "app-calendar", kind: "app", requires: [], app: { href: "/calendar", labelKey: "account.calendar", menu: true, order: 20, account: "calendarEnabled", routes: [], pages: [] } },
		{ id: "app-drive", kind: "app", requires: [], app: { href: "/drive", labelKey: "account.drive", menu: true, order: 40, account: "driveEnabled", routes: [], pages: [] } },
		{ id: "app-booking", kind: "app", requires: ["app-calendar"], app: { href: "/booking", labelKey: "calendar.bookings", menu: true, order: 30, routes: [], pages: [] } },
		{ id: "app-email", kind: "app", requires: [], app: { href: "/inbox", labelKey: "apps.email", menu: true, order: 10, routes: [], pages: [] } },
		{ id: "app-contacts", kind: "app", requires: [], app: { href: "/contacts", labelKey: "navigation.contacts", menu: true, order: 50, routes: [], pages: [] } },
	],
});

const { app, newDatabase } = await loadApp("app-registers", `
	export { emitAccountEvent, runAppJobs, getService, listCleanupFailures } from "./server/lib/apps/registers.ts";
	export { isAppAvailable, isAppBuilt, getVisibleApps } from "./server/lib/apps/availability.ts";
	export { isEmailAppOn } from "./server/lib/apps/mail-app.ts";
	export { getPluginStates, savePluginState } from "./server/lib/plugins/state.ts";
	export { createPluginStorage } from "./server/lib/plugins/storage.ts";
	export { pickSystemSender } from "./server/lib/email/system-mail.ts";
`, { mocks: { "#plugins/generated": generated, "#plugins/catalog.json": `export default ${catalog};` } });

const calls = () => (globalThis.__appRegisterCalls ??= []);

test("every app is on until an admin switches it off, also before the plugin tables exist", async (t) => {
	const { env, sqlite } = await newDatabase(t);
	sqlite.exec("DROP TABLE plugin_states");
	assert.equal(await app.isAppAvailable(env, "app-calendar"), true);
	assert.equal(await app.isAppAvailable(env, "app-contacts"), false, "an app that is not in the build is not available");
	assert.equal(app.isAppBuilt("app-contacts"), false);
	assert.equal(await app.isEmailAppOn({ DB: { prepare() { throw new Error("database down"); } } }), true, "a failed check counts as on");
});

test("switching an app off takes it and the apps that require it away", async (t) => {
	const { env } = await newDatabase(t, "INSERT INTO plugin_states (plugin_id, enabled, updated_at) VALUES ('app-calendar', 0, 1);");
	assert.equal(await app.isAppAvailable(env, "app-calendar"), false);
	assert.equal(await app.isAppAvailable(env, "app-booking"), false, "Booking requires Calendar here");
	assert.equal(await app.getService(env, "calendar.v1"), null);
	const visible = await app.getVisibleApps(env, { calendarEnabled: true, driveEnabled: false });
	assert.deepEqual(visible.map((entry) => entry.id), ["app-email"], "Drive is off for the account, Calendar for everyone");
});

test("the menu follows the account's own switches, in menu order", async (t) => {
	const { env } = await newDatabase(t);
	const visible = await app.getVisibleApps(env, { calendarEnabled: true, driveEnabled: true });
	assert.deepEqual(visible.map((entry) => entry.id), ["app-email", "app-calendar", "app-booking", "app-drive"]);
	assert.deepEqual((await app.getVisibleApps(env, { calendarEnabled: false })).map((entry) => entry.id), ["app-email", "app-booking", "app-drive"]);
	assert.deepEqual(await app.getService(env, "calendar.v1"), { name: "calendar" });
});

test("an account event reaches every app that is on, and a failing app stops nobody", async (t) => {
	const { env } = await newDatabase(t);
	calls().length = 0;
	const failed = await app.emitAccountEvent(env, "user.deleted", { userId: "u1" });
	assert.equal(failed, 1);
	assert.deepEqual(calls(), ["calendar:u1"]);
	const failures = await app.listCleanupFailures(env);
	assert.deepEqual(failures.map((failure) => [failure.owner, failure.entry, failure.message]), [["app-drive", "files", "storage is down"]]);
});

test("app jobs run only for apps that are on", async (t) => {
	const { env } = await newDatabase(t);
	calls().length = 0;
	await app.runAppJobs(env, new Date(), "frequent");
	assert.deepEqual(calls(), ["calendar:job"]);
	await app.savePluginState(env, "app-calendar", { enabled: false });
	calls().length = 0;
	await app.runAppJobs(env, new Date(), "frequent");
	assert.deepEqual(calls(), []);
});

test("plugin storage is scoped to its plugin", async (t) => {
	const { env } = await newDatabase(t);
	const one = app.createPluginStorage(env, "one");
	await one.put("notes", "a", { text: "hello" }, { key: "k", sort: 2 });
	assert.deepEqual((await one.get("notes", "a")).data, { text: "hello" });
	assert.equal(await app.createPluginStorage(env, "two").get("notes", "a"), null);
	await assert.rejects(one.put("bad name!", "a", {}), /Invalid collection/);
});

test("SYSTEM_EMAIL_FROM wins when its domain sends through Cloudflare; otherwise the old guess", async (t) => {
	const seed = `
		INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ('admin', 'admin@example.com', 'x', 'Admin', 'admin', 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, sending_provider, sending_enabled, created_at) VALUES ('d1', 'admin', 'example.com', 'zone-1', 'active', 'cloudflare', 1, 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, display_name, type, created_at) VALUES ('mb', 'admin', 'd1', 'admin', 'Admin', 'personal', 1);
	`;
	const { env } = await newDatabase(t, seed);
	assert.deepEqual(await app.pickSystemSender({ ...env, SYSTEM_EMAIL_FROM: "Flytower <no-reply@example.com>" }), { address: "no-reply@example.com", name: "Flytower" });
	assert.deepEqual(await app.pickSystemSender({ ...env, SYSTEM_EMAIL_FROM: "shared@example.com", CF_SYSTEM_EMAIL_FROM: "cf@example.com" }), { address: "cf@example.com", name: "Mailflare" });
	assert.deepEqual(await app.pickSystemSender({ ...env, SYSTEM_EMAIL_FROM: "no-reply@elsewhere.test" }), { address: "admin@example.com", name: "Admin" }, "an address on a domain that cannot send falls back to the guess");
	assert.deepEqual(await app.pickSystemSender(env), { address: "admin@example.com", name: "Admin" });
	// With Email off there are no mailboxes to guess from: only the configured sender.
	await app.savePluginState(env, "app-email", { enabled: false });
	assert.equal(await app.pickSystemSender(env), null);
	assert.deepEqual(await app.pickSystemSender({ ...env, SYSTEM_EMAIL_FROM: "no-reply@example.com" }), { address: "no-reply@example.com", name: "Mailflare" });
});
