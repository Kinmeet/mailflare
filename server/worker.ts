// Worker entrypoint. Nitro builds this file as the Worker's main module (nitro.entry in nuxt.config.ts).
//
// It wraps Nitro's module handler and adds what Nitro cannot express:
// - /api/realtime WebSocket upgrades, routed to the per-user RealtimeHub Durable Object. A 101
//   response carrying a webSocket cannot pass through h3, so this never reaches Nitro.
// - The email, queue and scheduled handlers. Nitro's own cloudflare:email and cloudflare:queue hooks
//   run inside waitUntil after the handler has returned, which is too late for setReject()/forward()
//   and for per-message ack/retry.
// - The RealtimeHub export, which must come from the Worker entrypoint.
// @simplewebauthn/server pulls in @peculiar/x509, whose tsyringe container needs the Reflect
// metadata API at import time. Without it every passkey route fails with a 500. (In `nuxt dev`, which
// does not use this entry, server/plugins/reflect-metadata.ts loads it.)
import "reflect-metadata";
import nitroHandler from "nitropack/presets/cloudflare/runtime/cloudflare-module";
import {
	processInboundMessage,
	storeRawToR2,
	type InboundQueueMessage,
} from "#lib/email/inbound";
import { processOutboundQueue, type OutboundQueueMessage } from "#lib/email/send";
import {
	isImportJobMessage,
	isPluginJobMessage,
	isInboundQueueMessage,
	isWebhookRetryMessage,
	settleInboundFailure,
	withD1BookmarkCookie,
	withD1ReadSession,
} from "./worker/utils";
import { runWithD1Session } from "#lib/d1-session-context";
import { processImportJob } from "#lib/import/jobs";
import { processPluginJob } from "#lib/plugins/host";
import { processWebhookRetry, type WebhookRetryMessage } from "#lib/email/webhooks";
import { resolveIncomingMail, forwardMessage } from "#lib/email/incoming";
import { createBatchBudget } from "#lib/deliverability/ingest";
import { getSessionFromToken, getUserFromSession } from "#lib/auth/session";
import { purgeExpiredOidcGrants } from "#lib/oidc/service";
import { dailyJobs, frequentJobs, runScheduledJob } from "#lib/scheduled/jobs";
import { handleDavRequest, isDavPath } from "#lib/dav/handler";
import { guardMtaStsHost, isMtaStsHost } from "#lib/deliverability/mta-sts";
import { getSessionTokenFromRequest } from "#lib/realtime/utils";
import { inboundAttachmentLimitReasonFromRaw } from "#lib/email/inbound-attachments";
import { hasValidSessionMutationOrigin } from "#lib/auth/origin";
import {
	getAccountForwardingDestination,
	isForwardedMarkerValid,
	MAILFLARE_FORWARDED_HEADER,
} from "#lib/email/account-forwarding";
import { processAgentDraftJob } from "#lib/agent/jobs/utils";
import { ensurePendingColumns } from "#db/pending-columns";
export { RealtimeHub } from "./realtime/hub";

/** hub:db, hub:blob and hub:kv resolve bindings from globalThis.__env__ outside a request. */
function bindEnv(env: CloudflareEnv): CloudflareEnv {
	(globalThis as { __env__?: unknown }).__env__ = env;
	return env;
}

export default {
	async fetch(request: Request, rawEnv: CloudflareEnv, ctx: ExecutionContext) {
		// (fork) Leave out columns whose migration is not applied yet; see #db/pending-columns.
		await ensurePendingColumns(rawEnv.DB);
		// An mta-sts.<domain> host serves the policy file and nothing else of the app.
		const requestUrl = new URL(request.url);
		const blocked = guardMtaStsHost({ hostname: requestUrl.hostname, pathname: requestUrl.pathname, method: request.method });
		if (blocked) return blocked;
		// CalDAV/CardDAV use methods route handlers cannot express (PROPFIND, REPORT). They skip the D1 read
		// session on purpose: a client that writes and then asks for changes must read its own writes.
		if (isDavPath(requestUrl.pathname)) {
			return (await handleDavRequest(request, bindEnv(rawEnv))) ?? new Response("Not found", { status: 404 });
		}
		// Reads go through a D1 session anchored at the client's bookmark cookie so D1 can serve
		// them from read replicas; email/queue/scheduled below keep primary reads on purpose.
		// The policy answer stays cookie free, so it opens no read session (which would add a bookmark cookie).
		const d1Session = isMtaStsHost(requestUrl.hostname) ? null : withD1ReadSession(rawEnv, request);
		const env = bindEnv(rawEnv);
		const url = requestUrl;
		if (url.pathname === "/api/realtime") {
			if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
				return new Response("Expected WebSocket upgrade", { status: 426 });
			}
			if (!hasValidSessionMutationOrigin(request)) {
				return new Response("Invalid origin", { status: 403 });
			}

			const token = getSessionTokenFromRequest(request);
			const [user, session] = await Promise.all([getUserFromSession(env, token), getSessionFromToken(env, token)]);
			if (!user || !session || user.disabled || user.deletedAt) {
				return new Response("Unauthorized", { status: 401 });
			}

			const hub = env.REALTIME.getByName(user.id);
			const hubRequest = new Request("https://mailflare-realtime/connect", request);
			hubRequest.headers.set("X-Mailflare-Realtime-User", user.id);
			hubRequest.headers.set("X-Mailflare-Realtime-Session", session.id);
			return hub.fetch(hubRequest);
		}

		// getEnv() reads bindings from cloudflare:workers, so the session travels with the request
		// through runWithD1Session rather than through the env passed to Nitro.
		const response = await runWithD1Session(d1Session?.session, () =>
			nitroHandler.fetch!(request as never, rawEnv as never, ctx as never) as unknown as Promise<Response>,
		);
		return withD1BookmarkCookie(request, response, d1Session?.session);
	},

	async email(message: ForwardableEmailMessage, rawEnv: CloudflareEnv, ctx: ExecutionContext) {
		await ensurePendingColumns(rawEnv.DB);
		const env = bindEnv(rawEnv);
		try {
			if (message.rawSize > 25 * 1024 * 1024) {
				message.setReject("Message rejected: raw email exceeds the 25 MiB receiving limit. Send a download link instead.");
				return;
			}
			// Domain routing rules are resolved here rather than in the queue because reject and
			// forward can only be actioned on the live ForwardableEmailMessage.
			const headerMap = Object.fromEntries(message.headers);
			const alreadyForwarded = await isForwardedMarkerValid(env, message.headers.get(MAILFLARE_FORWARDED_HEADER), headerMap);
			const decision = await resolveIncomingMail(env, message.from, message.to, {
				subject: message.headers.get("subject"),
				from: message.headers.get("from"),
				alreadyForwarded,
				all: headerMap,
			});

			if (decision?.action === "reject") {
				message.setReject(decision.rejectReason ?? "Message rejected by routing rule");
				return;
			}
			const raw = await new Response(message.raw).arrayBuffer();
			const attachmentLimitReason = await inboundAttachmentLimitReasonFromRaw(raw);
			if (attachmentLimitReason) {
				message.setReject(attachmentLimitReason);
				return;
			}

			if (decision?.action === "forward" && decision.forwardTo) {
				const forwarded = await forwardMessage(env, message, decision.forwardTo);
				// A forward rule drops the message unless it was explicitly asked to keep a copy.
				// If the forward itself failed we still store it, so mail is never silently lost.
				if (forwarded && !decision.keepCopy) return;
			}

			// Report mail is never forwarded, by a rule or by the account's forwarding address.
			if (!alreadyForwarded && decision?.action !== "report") {
				const forwardingDestination = await getAccountForwardingDestination(env, message.to);
				if (forwardingDestination) {
					await forwardMessage(env, message, forwardingDestination);
				}
			}
			const rawR2Key = await storeRawToR2(env, message.from, message.to, raw);
			const payload: InboundQueueMessage = {
				from: message.from,
				to: message.to,
				rawR2Key,
				headers: headerMap,
			};
			await env.INBOUND_QUEUE.send(payload);
		} catch (err) {
			console.error("Inbound enqueue failed", err);
			// setReject bounces permanently; throwing is a temporary SMTP failure, so the sender retries.
			throw err;
		}
	},

	async queue(batch: MessageBatch, rawEnv: CloudflareEnv): Promise<void> {
		await ensurePendingColumns(rawEnv.DB);
		const env = bindEnv(rawEnv);
		// One budget per batch, so the reverse lookups of every DMARC report in it stay within the invocation's subrequests.
		const reportBudget = createBatchBudget();
		for (const msg of batch.messages) {
			try {
				if (isInboundQueueMessage(msg.body)) {
					await processInboundMessage(env, msg.body, { reportBudget });
				} else if (typeof msg.body === "object" && msg.body !== null && (msg.body as { kind?: unknown }).kind === "agent.draft" && typeof (msg.body as { jobId?: unknown }).jobId === "string") {
					await processAgentDraftJob(env, (msg.body as { jobId: string }).jobId);
				} else if (isWebhookRetryMessage(msg.body)) {
					await processWebhookRetry(env, msg.body as WebhookRetryMessage);
				} else if (isImportJobMessage(msg.body)) {
					await processImportJob(env, { ...msg.body, attempt: msg.attempts });
				} else if (isPluginJobMessage(msg.body)) {
					await processPluginJob(env, msg.body);
				} else if (typeof msg.body === "object" && msg.body !== null && (msg.body as { kind?: unknown }).kind === "email.scheduled") {
					await processOutboundQueue(env, msg.body as OutboundQueueMessage);
				} else {
					throw new Error("Unknown queue message type");
				}
				msg.ack();
			} catch (err) {
				console.error("Queue processing failed", {
					rawR2Key: isInboundQueueMessage(msg.body) ? msg.body.rawR2Key : undefined,
					recipient: isInboundQueueMessage(msg.body) ? msg.body.to : undefined,
					attempts: msg.attempts,
					error: err,
				});
				if (isInboundQueueMessage(msg.body)) await settleInboundFailure({ attempts: msg.attempts, body: msg.body, ack: () => msg.ack(), retry: (o) => msg.retry(o) }, env, err);
				else msg.retry({ delaySeconds: 10 });
			}
		}
	},

	async scheduled(controller: ScheduledController, rawEnv: CloudflareEnv, ctx: ExecutionContext) {
		await ensurePendingColumns(rawEnv.DB);
		const env = bindEnv(rawEnv);
		const now = new Date(controller.scheduledTime);
		// Both crons run the frequent jobs; the daily ones belong to 02:00 UTC alone (#lib/scheduled/jobs).
		// The OIDC grant purge is the fork's own daily job.
		const jobs = [
			...frequentJobs(env, now),
			...(controller.cron === "0 2 * * *" ? dailyJobs(env, now) : []),
			...(controller.cron === "0 2 * * *" ? [{ name: "OIDC grant purge", run: () => purgeExpiredOidcGrants(env) }] : []),
		];
		for (const job of jobs) ctx.waitUntil(runScheduledJob(job));
	},
} satisfies ExportedHandler<CloudflareEnv>;
