import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems } from "@mailflare/plugin-sdk/host/db/schema";
import { authorizeDrive } from "../../../system/lib/drive/auth";
import { withoutTrashedAncestors } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { driveRoleForMember, getSharedDriveRole } from "@mailflare/plugin-sdk/host/lib/drive/shared-drives";
import { canEditDrive } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/**
 * Every folder the user owns (not trashed), flat; the client builds the tree for the "Move to folder" menu.
 * Fork: with `?drive=<id>`, the folders of a shared drive the user can edit.
 */
async function getHandler(request: Request) {
	const auth = await authorizeDrive(request);
	if (auth.error) return auth.error;
	const { db, user } = auth;
	let ownerId = user.id;
	const driveId = new URL(request.url).searchParams.get("drive");
	if (driveId) {
		const role = await getSharedDriveRole(db, user, driveId);
		if (!role || !canEditDrive(driveRoleForMember(role))) return NextResponse.json({ error: "Drive not found" }, { status: 404 });
		ownerId = driveId;
	}
	const rows = await db.select().from(driveItems).where(and(eq(driveItems.ownerId, ownerId), eq(driveItems.kind, "folder"), isNull(driveItems.trashedAt))).limit(2000);
	const folders = await withoutTrashedAncestors(db, rows);
	return NextResponse.json({ folders: folders.map((folder) => ({ id: folder.id, name: folder.name, parentId: folder.parentId })) });
}

export const GET = appGate("app-drive", getHandler);
