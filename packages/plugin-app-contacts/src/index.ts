import { definePlugin } from "@mailflare/plugin-sdk";

/**
 * The Contacts app. Its handlers, screens and register entries move into this package in the app's own phase
 * (docs/PORTING.md, "Apps and plugins"); until then its code is still in the system layer and this only names the app.
 */
export default definePlugin({
	id: "app-contacts",
	version: "1.0.0",
	mailflare: ">=0.5.0",
	name: "Contacts",
	description: "Address book and recipient lookup.",
	capabilities: [],
});
