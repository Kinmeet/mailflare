import * as r0 from "./routes/drive/attachments/route";
import * as r1 from "./routes/drive/attachments/[id]/content/route";
import * as r2 from "./routes/drive/folders/route";
import * as r3 from "./routes/drive/import/files/route";
import * as r4 from "./routes/drive/import/folders/route";
import * as r5 from "./routes/drive/items/route";
import * as r6 from "./routes/drive/items/[id]/route";
import * as r7 from "./routes/drive/items/[id]/content/route";
import * as r8 from "./routes/drive/items/[id]/link/route";
import * as r9 from "./routes/drive/items/[id]/shares/route";
import * as r10 from "./routes/drive/items/bulk/route";
import * as r11 from "./routes/drive/owners/[id]/avatar/route";
import * as r12 from "./routes/drive/public/[token]/route";
import * as r13 from "./routes/drive/upload/route";
import * as r14 from "./routes/drive/upload/[id]/route";
import * as r15 from "./routes/drives/route";
import * as r16 from "./routes/drives/[id]/route";
import * as r17 from "./routes/drives/[id]/members/route";
import * as r18 from "./routes/messages/[messageId]/attachments/[attachmentId]/save-to-drive/route";
import * as r19 from "./routes/shared-drives/route";
import * as r20 from "./routes/shared-drives/[id]/restore/route";
import * as r21 from "./routes/shared-files/[id]/route";

/** Route handlers by the path they answer under /api, picked up by the build's generated app registry. Fork-only: drives and shared-drives. */
export default {
	"drive/attachments": r0,
	"drive/attachments/[id]/content": r1,
	"drive/folders": r2,
	"drive/import/files": r3,
	"drive/import/folders": r4,
	"drive/items": r5,
	"drive/items/[id]": r6,
	"drive/items/[id]/content": r7,
	"drive/items/[id]/link": r8,
	"drive/items/[id]/shares": r9,
	"drive/items/bulk": r10,
	"drive/owners/[id]/avatar": r11,
	"drive/public/[token]": r12,
	"drive/upload": r13,
	"drive/upload/[id]": r14,
	"drives": r15,
	"drives/[id]": r16,
	"drives/[id]/members": r17,
	"messages/[messageId]/attachments/[attachmentId]/save-to-drive": r18,
	"shared-drives": r19,
	"shared-drives/[id]/restore": r20,
	"shared-files/[id]": r21,
};
