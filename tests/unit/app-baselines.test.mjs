import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { describe, expect, it } from "vitest";
import { generateAll, root } from "../../scripts/generate-app-baselines.mjs";

describe("app baselines", () => {
	it("are what the core migration history gives (run bun run db:baselines)", () => {
		for (const [path, content] of generateAll()) {
			expect(existsSync(path) ? readFileSync(path, "utf8") : null, relative(root, path)).toBe(content);
		}
	});
});
