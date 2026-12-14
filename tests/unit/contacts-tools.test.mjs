import assert from "node:assert/strict";
import { test } from "vitest";
import { loadApp } from "./helpers/real-db.mjs";

// Contacts offers search_contacts to the Assistant through its `tools` register (upstream 0.6.0), with the real build's
// plugin list; switching the app off takes the tool away.
const { app, newDatabase } = await loadApp("contacts-tools", `
	export { activeTools, assistantPluginTools } from "./server/lib/tools/registry.ts";
`);

const seed = `
	INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ('u1', 'u1@example.com', 'hash', 'One', 'user', 1), ('u2', 'u2@example.com', 'hash', 'Two', 'user', 1);
	INSERT INTO contacts (id, user_id, email, display_name, source, created_at) VALUES
		('u1:ada@example.org', 'u1', 'ada@example.org', 'Ada Lovelace', 'manual', 1),
		('u1:bob@example.org', 'u1', 'bob@example.org', 'Bob', 'collected', 1),
		('u2:ada@example.org', 'u2', 'ada@example.org', 'Ada (u2)', 'manual', 1);
`;
const user = { id: "u1", email: "u1@example.com", role: "user" };

test("the Assistant finds the user's own contacts through the Contacts app's tool", async (t) => {
	const { env } = await newDatabase(t, seed);
	const tools = await app.assistantPluginTools(env, { env, user });
	assert.ok(tools.search_contacts, "search_contacts is offered");
	const result = await tools.search_contacts.execute({ query: "ada", limit: 20 });
	assert.deepEqual(result.contacts.map((contact) => [contact.email, contact.name]), [["ada@example.org", "Ada Lovelace"]]);
});

test("with Contacts switched off the tool is gone", async (t) => {
	const { env } = await newDatabase(t, `${seed} INSERT INTO plugin_states (plugin_id, enabled, updated_at) VALUES ('app-contacts', 0, 1);`);
	assert.equal((await app.activeTools(env, user)).some((tool) => tool.name === "search_contacts"), false);
});
