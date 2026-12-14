// Fork-only: shared drives (migration 0094). Lists the drives the person can reach and creates new ones.
import { NextResponse } from "next/server";
import { authorizeDrive } from "../../system/lib/drive/auth";
import { getDriveStorageUsed } from "@mailflare/plugin-sdk/host/lib/drive/storage";
import { canCreateSharedDrives, createSharedDrive, listSharedDrivesFor, normalizeSharedDriveName } from "@mailflare/plugin-sdk/host/lib/drive/shared-drives";
import { createAuditLog } from "@mailflare/plugin-sdk/host/lib/mailboxes/audit";
import { isMissingTableError } from "@mailflare/plugin-sdk/host/lib/database-errors";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

async function getHandler(request: Request) {
	const auth = await authorizeDrive(request);
	if (auth.error) return auth.error;
	const drives = await listSharedDrivesFor(auth.db, auth.user);
	return NextResponse.json({ drives, canCreate: canCreateSharedDrives(auth.user) });
}

/** Creates a drive. Admins who manage users only; the creator becomes its first Manage member. */
async function postHandler(request: Request) {
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	if (!canCreateSharedDrives(user)) return NextResponse.json({ error: "Only admins can create shared drives" }, { status: 403 });
	const body = await request.json().catch(() => ({})) as { name?: unknown };
	const name = normalizeSharedDriveName(body.name);
	if (!name) return NextResponse.json({ error: "Enter a name for the drive" }, { status: 400 });
	let id: string;
	try {
		id = await createSharedDrive(db, { name, creatorId: user.id });
	} catch (error) {
		// Shared drives need migration 0094; until it is applied, say so rather than fail.
		if (isMissingTableError(error)) return NextResponse.json({ error: "Apply the latest database update from the admin update card first" }, { status: 409 });
		throw error;
	}
	await createAuditLog(env, { actorUserId: user.id, targetUserId: id, action: "drive.created", metadata: { name } });
	return NextResponse.json({ drive: { id, name, role: "manage", storageLimitBytes: null, storageUsed: await getDriveStorageUsed(db, id) } }, { status: 201 });
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
