import { and, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb } from "#db";
import { calendarEvents, domains, mailboxes, messageAttachments, messages, sessions, users } from "#db/schema";
import { canManageDomains, canManageUsers, isPrimaryAdmin } from "#lib/auth/admin";
import type { SessionUser } from "#lib/auth/types";
import { emitAccountEvent } from "#lib/apps/registers";
import { removeMailboxDomainRouting } from "#lib/mailboxes/domain-addresses";
import { avatarKeyFor } from "#handlers/api/profile/avatar/utils";
import { getAccountPurgeCutoff } from "./deletion-utils";
import type { DeleteAccountsInput, DeleteAccountsResult } from "./deletion-types";
import { deleteUnreferencedObjects } from "#lib/drive/shared-objects";
import { isPersonAccountId } from "#lib/accounts/kind";

const CHUNK = 50;

function chunks<T>(items: T[], size = CHUNK): T[][] {
	const out: T[][] = [];
	for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
	return out;
}

/**
 * Hands an account's data to another account. Calendar events move here; Drive (in its package) moves its files on
 * `user.transferred`, putting the top-level items into a folder on the receiving account.
 */
export async function transferAccountData(env: CloudflareEnv, fromId: string, fromName: string, toId: string): Promise<void> {
	const db = getDb(env);
	await db.update(calendarEvents).set({ userId: toId }).where(eq(calendarEvents.userId, fromId));
	// Apps that live in their packages hand over their own data (upstream fires only this; the calendar step above
	// moves into Calendar in its phase). A failing app is listed, never thrown.
	await emitAccountEvent(env, "user.transferred", { userId: fromId, fromName, toUserId: toId });
}

/**
 * Soft-deletes accounts: they are disabled, signed out and stamped with `deletedAt`. They can be restored until the
 * scheduled purge removes them after the retention window. Optionally hands their Drive and calendar data to another account,
 * which must also take any domains they own (fork-only).
 */
export async function deleteAccounts(env: CloudflareEnv, actor: SessionUser, input: DeleteAccountsInput): Promise<DeleteAccountsResult> {
	if (!canManageUsers(actor)) return { ok: false, status: 403, error: "You do not have permission to manage users" };
	const ids = [...new Set(input.ids)];
	if (!ids.length) return { ok: false, status: 400, error: "Select at least one account" };
	const db = getDb(env);
	const targets: (typeof users.$inferSelect)[] = [];
	for (const group of chunks(ids)) targets.push(...(await db.select().from(users).where(inArray(users.id, group))));
	// Fork-only: a shared inbox's hidden account is deleted with its inbox, not here.
	const people = await Promise.all(targets.map((target) => isPersonAccountId(db, target.id)));
	if (targets.length !== ids.length || people.includes(false)) return { ok: false, status: 404, error: "Account not found" };
	for (const target of targets) {
		if (target.id === actor.id) return { ok: false, status: 400, error: "You cannot delete your own account" };
		if (target.isPrimaryAdmin) return { ok: false, status: 403, error: "The primary admin cannot be deleted" };
		if (!isPrimaryAdmin(actor) && target.role === "admin") return { ok: false, status: 403, error: "Only the primary admin can manage admin accounts" };
		if (target.deletedAt) return { ok: false, status: 409, error: `${target.email} is already deleted` };
	}
	const transferToId = input.transferToId || null;
	// Fork-only: a domain owner's purge would cascade to every mailbox on their domains, other people's and
	// shared inboxes included. Their domains must be handed to someone in the same step, or removed first.
	const ownedDomains: { id: string; hostname: string }[] = [];
	for (const group of chunks(ids)) ownedDomains.push(...(await db.select({ id: domains.id, hostname: domains.hostname }).from(domains).where(inArray(domains.userId, group))));
	if (ownedDomains.length && !transferToId) {
		return { ok: false, status: 409, error: `Choose an account to transfer data to. It also takes over ${ownedDomains.map((domain) => domain.hostname).sort().join(", ")}, which would otherwise be removed with every mailbox on ${ownedDomains.length === 1 ? "it" : "them"}.` };
	}
	if (transferToId) {
		const [recipient] = await db.select().from(users).where(eq(users.id, transferToId)).limit(1);
		if (!recipient || !(await isPersonAccountId(db, recipient.id)) || recipient.disabled || recipient.deletedAt || ids.includes(recipient.id)) {
			return { ok: false, status: 400, error: "Choose an active account to transfer data to" };
		}
		if (!isPrimaryAdmin(actor) && recipient.role === "admin" && recipient.id !== actor.id) {
			return { ok: false, status: 403, error: "Only the primary admin can transfer data to an admin account" };
		}
		if (ownedDomains.length && !canManageDomains(recipient)) {
			return { ok: false, status: 400, error: "Domains can only be transferred to an admin who manages domains" };
		}
		for (const target of targets) await transferAccountData(env, target.id, target.name || target.email, recipient.id);
		for (const group of chunks(ownedDomains.map((domain) => domain.id))) await db.update(domains).set({ userId: recipient.id }).where(inArray(domains.id, group));
	}
	const now = new Date();
	for (const group of chunks(ids)) {
		await db.update(users).set({ deletedAt: now, disabled: true }).where(inArray(users.id, group));
		await db.delete(sessions).where(inArray(sessions.userId, group));
	}
	return { ok: true, deleted: ids.length };
}

export async function restoreAccount(env: CloudflareEnv, actor: SessionUser, id: string): Promise<DeleteAccountsResult> {
	if (!canManageUsers(actor)) return { ok: false, status: 403, error: "You do not have permission to manage users" };
	const db = getDb(env);
	const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
	if (!target) return { ok: false, status: 404, error: "Account not found" };
	if (!target.deletedAt) return { ok: false, status: 409, error: "Account is not deleted" };
	if (!isPrimaryAdmin(actor) && target.role === "admin") return { ok: false, status: 403, error: "Only the primary admin can manage admin accounts" };
	await db.update(users).set({ deletedAt: null, disabled: false }).where(eq(users.id, id));
	return { ok: true, deleted: 0 };
}

async function purgeAccount(env: CloudflareEnv, account: typeof users.$inferSelect): Promise<void> {
	const db = getDb(env);
	// Each app cleans up what only it owns, before the rows it looks them up by go away. A failure is recorded and
	// never stops the purge: the account must stay deletable whatever one app does. Until an app moves into its
	// package (docs/PORTING.md, "Apps and plugins"), its clean-up below still runs here.
	await emitAccountEvent(env, "user.deleted", { userId: account.id });
	const owned = await db.select().from(mailboxes).where(eq(mailboxes.userId, account.id));
	for (const mailbox of owned) {
		try {
			await removeMailboxDomainRouting(env, db, mailbox);
		} catch (error) {
			console.error("Account purge: could not remove routing", { mailboxId: mailbox.id, error });
		}
	}
	for (const mailbox of owned) {
		const raw = await db.select({ key: messages.rawR2Key }).from(messages).where(and(eq(messages.mailboxId, mailbox.id), isNotNull(messages.rawR2Key)));
		const attachments = await db.select({ id: messageAttachments.id, key: messageAttachments.r2Key }).from(messageAttachments).innerJoin(messages, eq(messages.id, messageAttachments.messageId)).where(eq(messages.mailboxId, mailbox.id));
		const rawKeys = raw.map((row) => row.key).filter((key): key is string => !!key);
		for (const group of chunks(rawKeys, 500)) await env.BUCKET.delete(group);
		// Another user's Drive item may share an attachment object.
		await deleteUnreferencedObjects(env, db, attachments.map((row) => row.key), { attachmentIds: attachments.map((row) => row.id) });
	}
	await env.BUCKET.delete(account.avatarKey ?? avatarKeyFor(account.id));
	await db.delete(users).where(eq(users.id, account.id));
}

/** Removes accounts whose restore window has ended, with their data. Runs from the daily scheduled handler. */
export async function runAccountRetention(env: CloudflareEnv, now = new Date()): Promise<number> {
	const db = getDb(env);
	const expired = await db.select().from(users).where(and(isNotNull(users.deletedAt), lte(users.deletedAt, getAccountPurgeCutoff(now)))).limit(20);
	let removed = 0;
	for (const account of expired) {
		try {
			await purgeAccount(env, account);
			removed += 1;
		} catch (error) {
			console.error("Account purge failed", { userId: account.id, error });
		}
	}
	return removed;
}
