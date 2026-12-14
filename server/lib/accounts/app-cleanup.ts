import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "#db";
import { isMissingTableError } from "#lib/database-errors";
import { calendarEvents, driveItems } from "#db/schema";
import { deleteDriveItems } from "#lib/drive/access";
import { driveObjectKey } from "#lib/drive/utils";
import { newId } from "#lib/ids";

/*
 * What each app does about an account event. The apps register these through `account.events`
 * (packages/plugin-app-*), the system only fires the event (server/lib/apps/registers.ts).
 * Upstream's file also holds Email's; it comes across when Email moves into its package.
 */

const CHUNK = 50;

function chunks<T>(items: T[], size = CHUNK): T[][] {
	const out: T[][] = [];
	for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
	return out;
}

/** Drive: the account's files and folders, with the stored objects nobody else references. */
export async function cleanupDriveData(env: CloudflareEnv, userId: string): Promise<void> {
	const db = getDb(env);
	const rootItems = await db.select().from(driveItems).where(and(eq(driveItems.ownerId, userId), isNull(driveItems.parentId)));
	if (rootItems.length) await deleteDriveItems(env, rootItems);
}

/**
 * Drive, for "Remove data": every account's files, with the stored objects nobody else references, before the tables go.
 * Stops when a round removes nothing more (rows that cannot be reached from a top-level folder stay for the table drop).
 */
export async function cleanupAllDriveData(env: CloudflareEnv): Promise<void> {
	const db = getDb(env);
	let previous = "";
	for (let round = 0; round < 2000; round += 1) {
		let owners: string[];
		try {
			owners = (await db.selectDistinct({ id: driveItems.ownerId }).from(driveItems).limit(50)).map((row) => row.id).sort();
		} catch (error) {
			// Already removed.
			if (isMissingTableError(error)) return;
			throw error;
		}
		const key = owners.join(",");
		if (!owners.length || key === previous) return;
		previous = key;
		for (const ownerId of owners) await cleanupDriveData(env, ownerId);
	}
}

/**
 * Drive: hands the files (documents included) to another account. Items that sat at the top level go into a folder on the
 * receiving account so they do not mix with its own files.
 */
export async function transferDriveData(env: CloudflareEnv, fromId: string, fromName: string, toId: string): Promise<void> {
	const db = getDb(env);
	const items = await db.select().from(driveItems).where(eq(driveItems.ownerId, fromId));
	if (!items.length) return;
	// Stored objects are keyed by owner unless the row records its key, so pin the key before the owner changes.
	for (const row of items) {
		if (row.kind === "file" && !row.r2Key) await db.update(driveItems).set({ r2Key: driveObjectKey(fromId, row.id) }).where(eq(driveItems.id, row.id));
	}
	const folderId = newId();
	await db.insert(driveItems).values({ id: folderId, ownerId: toId, parentId: null, kind: "folder", name: `Files from ${fromName}`.slice(0, 255) });
	const rootIds = items.filter((row) => !row.parentId).map((row) => row.id);
	for (const ids of chunks(rootIds)) await db.update(driveItems).set({ parentId: folderId }).where(inArray(driveItems.id, ids));
	await db.update(driveItems).set({ ownerId: toId }).where(and(eq(driveItems.ownerId, fromId), isNull(driveItems.uploadId)));
}

/** Calendar: hands the events to another account. */
export async function transferCalendarData(env: CloudflareEnv, fromId: string, toId: string): Promise<void> {
	await getDb(env).update(calendarEvents).set({ userId: toId }).where(eq(calendarEvents.userId, fromId));
}
