import { eq } from "drizzle-orm";
import { getDb } from "#db";
import { appSettings } from "#db/schema";
import type { Branding } from "./types";
import brand from "#brand/brand";

export const APP_SETTINGS_ID = "default";
// Fork-only: the deployment's name (brands/<deployment>/brand.ts), shown until one is set on the Branding page.
export const DEFAULT_APP_NAME = brand.appName;
// The column's default from upstream's migration 0012. A database still holding it has never had a name set.
const UPSTREAM_APP_NAME = "Mailflare";
export const BRANDING_ICON_KEY = "branding/app-icon";

export async function getBranding(env: CloudflareEnv): Promise<Branding> {
	try {
		const [settings] = await getDb(env)
			.select()
			.from(appSettings)
			.where(eq(appSettings.id, APP_SETTINGS_ID))
			.limit(1);
		return {
			appName: settings?.appName && settings.appName !== UPSTREAM_APP_NAME ? settings.appName : DEFAULT_APP_NAME,
			hasCustomIcon: !!settings?.iconKey,
			canCustomizeBranding: true,
		};
	} catch {
		return { appName: DEFAULT_APP_NAME, hasCustomIcon: false, canCustomizeBranding: true };
	}
}

export async function updateBranding(
	env: CloudflareEnv,
	input: { appName: string; icon?: File | null },
): Promise<Branding> {
	let iconKey: string | undefined;
	if (input.icon) {
		iconKey = BRANDING_ICON_KEY;
		await env.BUCKET.put(iconKey, await input.icon.arrayBuffer(), {
			httpMetadata: { contentType: input.icon.type },
		});
	}

	await getDb(env)
		.insert(appSettings)
		.values({
			id: APP_SETTINGS_ID,
			appName: input.appName,
			iconKey: iconKey ?? null,
		})
		.onConflictDoUpdate({
			target: appSettings.id,
			set: {
				appName: input.appName,
				...(iconKey ? { iconKey } : {}),
				updatedAt: new Date(),
			},
		});
	return getBranding(env);
}
