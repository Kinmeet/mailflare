import { describe, expect, it } from "vitest";
import { parseRoutesFile } from "../../scripts/route-stubs-utils.mjs";

describe("parseRoutesFile", () => {
	it("reads upstream's routes map: quoted paths, dynamic segments and the shorthand", () => {
		const source = `import * as contacts from "./routes/contacts";
import * as r1 from "./routes/drive/items/[id]/content/route";

/** Route handlers by the path they answer under /api. */
export default {
	contacts,
	"drive/items/[id]/content": r1, // trailing comment
	"files/[...path]": r1,
};
`;
		expect(parseRoutesFile(source)).toEqual([
			{ path: "contacts", module: "./routes/contacts" },
			{ path: "drive/items/[id]/content", module: "./routes/drive/items/[id]/content/route" },
			{ path: "files/[...path]", module: "./routes/drive/items/[id]/content/route" },
		]);
	});

	it("refuses an entry it cannot read rather than dropping the route", () => {
		expect(() => parseRoutesFile(`import * as a from "./a";\nexport default { "x": b };\n`)).toThrow(/cannot read/);
		expect(() => parseRoutesFile(`export const routes = {};\n`)).toThrow(/export default/);
	});
});
