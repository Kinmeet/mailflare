import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSecurityHeaders } from './server/lib/security/headers'
import { resolvePlugins } from './scripts/resolve-plugins.mjs'

// Mailflare on Nuxt, deployed as a single Cloudflare Worker.
// A port of upstream Mailflare (Next.js); see README.md and docs/.
// Where this build deploys. One repository serves more than one Cloudflare account: each account's
// Workers Build sets MAILFLARE_DEPLOYMENT, and a build without it is Flytower's. Resource names are
// the same in every account; only their ids, the Worker name and the host differ.
interface Deployment {
  workerName: string
  host: string
  d1: string
  kv: string
  cache: string
  previewD1: string
  previewKv: string
  previewCache: string
  /** R2 jurisdiction of both buckets, when they were created in one. */
  r2Jurisdiction?: 'eu'
}
const DEPLOYMENTS: Record<string, Deployment> = {
  flytower: {
    workerName: 'flytower-mail',
    host: 'mail.flytower.dev',
    d1: '2c5e6a86-7940-44cc-9f11-2dc855d60cd9',
    kv: '7508952e90a94acca8e3b1cb27854e9f',
    cache: 'f35fc0ad21a5478ca13216230146e872',
    previewD1: '6fc59f07-dc1d-43cc-b8ed-685968bd83c1',
    previewKv: '35228e8c35d543c7ba6f0fac4ab6252b',
    previewCache: '62a063fafcc846dfaad838866e96a347',
  },
  // Kinmeet's interim mail, on the Kinmeet account. Data stays in Europe: D1 in Western Europe and
  // R2 in the EU jurisdiction.
  kinmeet: {
    workerName: 'kinmeet-mail',
    host: 'mail.kinmeet.org.uk',
    d1: '0398d858-275a-4352-aaa9-0e07aaa8eb52',
    kv: '38dde21dc7c04bc3bdda7d233cb8febb',
    cache: 'dc1a50d4e4454d9aa2f6e7dc2dc810b5',
    previewD1: '41b5856d-f2e1-4e41-be63-a7182d528fd3',
    previewKv: '959a8f3d109a4c3ab2f11a246bf419ff',
    previewCache: '1a7931e68a7848099141e8107083816e',
    r2Jurisdiction: 'eu',
  },
}
const deploymentName = process.env.MAILFLARE_DEPLOYMENT || 'flytower'
const deployment = DEPLOYMENTS[deploymentName]
if (!deployment) throw new Error(`Unknown MAILFLARE_DEPLOYMENT "${deploymentName}"; expected one of ${Object.keys(DEPLOYMENTS).join(', ')}`)
const D1_DATABASE_ID = deployment.d1
const KV_NAMESPACE_ID = deployment.kv
const CACHE_NAMESPACE_ID = deployment.cache
const WORKER_NAME = deployment.workerName
const HOST = deployment.host
const R2_JURISDICTION = deployment.r2Jurisdiction ? { jurisdiction: deployment.r2Jurisdiction } : {}
// Preview-only resources for Worker Previews (see `previews` below).
const PREVIEW_D1_DATABASE_ID = deployment.previewD1
const PREVIEW_KV_NAMESPACE_ID = deployment.previewKv
const PREVIEW_CACHE_NAMESPACE_ID = deployment.previewCache
const r = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineNuxtConfig({
  // Each app in packages/plugin-app-* is a Nuxt layer, built only when mailflare.config.json includes the app
  // (scripts/resolve-plugins.mjs; docs/PORTING.md, "Apps and plugins").
  extends: resolvePlugins().layers,
  compatibilityDate: '2026-11-01',
  future: { compatibilityVersion: 4 },
  modules: ['@nuxthub/core', '@nuxt/ui', '@nuxt/eslint', '@nuxtjs/turnstile', '@nuxt/a11y'],
  css: ['~/assets/css/main.css'],
  // A signed-in app: rendered in the browser. The Worker serves the shell and the API.
  ssr: false,
  devtools: { enabled: true },
  // The page shell's language before the app starts; app.vue then follows the chosen language.
  app: { head: { htmlAttrs: { lang: 'en' } } },
  // Upstream's storage key, so a saved light/dark choice carries over.
  colorMode: { storageKey: 'mailflare-theme' },
  // Public values the browser needs. Override at runtime with NUXT_PUBLIC_* vars on the Worker.
  runtimeConfig: {
    public: {
      // Cloudflare Turnstile on sign-in, setup and password reset; off when empty (upstream's
      // NEXT_PUBLIC_TURNSTILE_SITE_KEY). The server checks tokens only when TURNSTILE_SECRET_KEY is set.
      turnstile: { siteKey: '' },
    },
  },
  // @nuxtjs/turnstile loads the widget's script and renders it (AuthTurnstile wraps it). The server
  // verifies tokens itself, so the module's validate endpoint stays off. Its dev-only test site key
  // is cleared so the widget appears only where a real key is configured, as before.
  turnstile: { siteKey: '', addValidateEndpoint: false },
  // Upstream's security headers (CSP, HSTS, COOP, frame and referrer policy) on every response, as its
  // next.config.ts set them. Nitro also writes them to .output/public/_headers for static assets.
  // Routes that send their own headers (attachments, Drive, JMAP) keep theirs.
  routeRules: {
    '/**': { headers: Object.fromEntries(getSecurityHeaders().map(({ key, value }) => [key, value])) },
    '/sw.js': { headers: { 'cache-control': 'no-cache' } },
  },
  // Icons used in the app are bundled into the client, so nothing is fetched from Iconify at runtime.
  icon: { clientBundle: { scan: true }, serverBundle: 'local' },

  // Ported server code keeps upstream's layout: #lib is upstream's src/lib, #db is src/db and
  // #handlers is the API route tree (src/app/api and friends).
  alias: {
    '#lib': r('./server/lib'),
    '#db': r('./server/db'),
    '#handlers': r('./server/handlers'),
    // Upstream's src/plugins/generated*: what scripts/resolve-plugins.mjs chose for this build.
    '#plugins': r('./server/generated/plugins'),
    // App packages keep upstream's Next.js imports; these are the fork's stand-ins (docs/PORTING.md, "Apps and plugins").
    'next/server': r('./server/lib/http/next-compat.ts'),
    'next/headers': r('./server/lib/http/next-compat.ts'),
    // The deployment's brand: name and palette (brand.ts), fonts and colours (theme.css), and the static
    // icons, manifest and offline page (public/, served below).
    '#brand': r(`./brands/${deploymentName}`),
  },

  hub: {
    // Migrations are applied by the in-app runner (server/lib/migrations), not by NuxtHub.
    db: { dialect: 'sqlite', driver: 'd1', connection: { databaseId: D1_DATABASE_ID }, applyMigrationsDuringDev: false },
    blob: { driver: 'cloudflare-r2', binding: 'BUCKET', bucketName: 'mailflare-raw', ...R2_JURISDICTION },
    kv: { driver: 'cloudflare-kv-binding', namespaceId: KV_NAMESPACE_ID },
    cache: { driver: 'cloudflare-kv-binding', namespaceId: CACHE_NAMESPACE_ID },
  },

  // Custom Worker entry for builds only: wraps Nitro's module handler and adds the realtime Durable
  // Object plus the email, queue and scheduled handlers (see server/worker.ts). In `nuxt dev` it would
  // replace Nitro's dev server entry, so the dev worker would never start listening.
  $production: { nitro: { entry: r('./server/worker.ts') } },

  nitro: {
    preset: 'cloudflare_module',
    // The brand's icons, manifest.webmanifest and offline.html, served from the site root beside public/.
    publicAssets: [{ dir: r(`./brands/${deploymentName}/public`), baseURL: '/' }],
    // Drizzle Kit 1.0 has no `drizzle-kit/api`; NuxtHub's dev-only Studio handler still imports it.
    alias: { 'drizzle-kit/api': r('./server/dev/drizzle-kit-api.ts') },
    // Lets ported code read the current request (cookies(), headers()) without threading the event.
    experimental: { asyncContext: true },
    // Imported for its side effect in server/worker.ts (passkeys need the Reflect metadata API).
    moduleSideEffects: ['reflect-metadata'],
    typescript: { tsConfig: { compilerOptions: { noImplicitAny: false, noUncheckedIndexedAccess: false, allowImportingTsExtensions: true, lib: ["esnext", "dom", "dom.iterable"] } } },
      cloudflare: {
      deployConfig: true,
      nodeCompat: true,
      wrangler: {
        name: WORKER_NAME,
        compatibility_date: '2026-11-01',
        compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
        routes: [{ pattern: HOST, custom_domain: true }],
        observability: { enabled: true },
        upload_source_maps: true,
        images: { binding: 'IMAGES' },
        ai: { binding: 'AI' },
        send_email: [{ name: 'EMAIL' }],
        services: [{ binding: 'WORKER_SELF_REFERENCE', service: WORKER_NAME }],
        triggers: { crons: ['0 2 * * *', '*/5 * * * *'] },
        vars: { CF_EMAIL_WORKER_NAME: WORKER_NAME, APP_URL: `https://${HOST}` },
        // @ts-expect-error ratelimits is valid Wrangler config but missing from Nitro's type
        ratelimits: [
          { name: 'LOGIN_RATE_LIMIT', namespace_id: '1001', simple: { limit: 20, period: 60 } },
          { name: 'AGENT_RATE_LIMIT', namespace_id: '1002', simple: { limit: 120, period: 60 } },
          { name: 'DAV_RATE_LIMIT', namespace_id: '1004', simple: { limit: 600, period: 60 } },
          { name: 'DAV_WRITE_RATE_LIMIT', namespace_id: '1005', simple: { limit: 120, period: 60 } },
        ],
        durable_objects: { bindings: [{ name: 'REALTIME', class_name: 'RealtimeHub' }] },
        migrations: [{ tag: 'v1', new_sqlite_classes: ['RealtimeHub'] }],
        queues: {
          producers: [
            { binding: 'INBOUND_QUEUE', queue: 'mailflare-inbound' },
            { binding: 'OUTBOUND_QUEUE', queue: 'mailflare-outbound' },
            { binding: 'AGENT_QUEUE', queue: 'mailflare-agent' },
          ],
          consumers: [
            // Mail waits out a database that is behind the code (300 s per retry, about an hour).
            // Keep max_retries in step with INBOUND_MAX_RETRIES in server/worker/utils.ts; the last failed attempt moves the raw mail to dead/.
            { queue: 'mailflare-inbound', max_batch_size: 5, max_batch_timeout: 1, max_retries: 12, dead_letter_queue: 'mailflare-inbound-dlq' },
            { queue: 'mailflare-outbound', max_batch_size: 5, max_retries: 3 },
            { queue: 'mailflare-agent', max_batch_size: 1, max_retries: 3 },
          ],
        },
        // Worker Previews (pull request builds run `wrangler preview`). Previews inherit no bindings,
        // so each one is repeated here against preview-only resources: production mail, files and
        // queues are never touched from a branch. Queues have no consumer for previews, so mail
        // processing, imports and webhook retries do not run there; sending is off (no EMAIL binding).
        // The Durable Object gets its own namespace per Preview automatically. A fresh preview
        // database opens on /setup, which applies the migrations.
        previews: {
          vars: { CF_EMAIL_WORKER_NAME: WORKER_NAME },
          ai: { binding: 'AI' },
          images: { binding: 'IMAGES' },
          d1_databases: [{ binding: 'DB', database_name: 'mailflare-preview', database_id: PREVIEW_D1_DATABASE_ID }],
          r2_buckets: [{ binding: 'BUCKET', bucket_name: 'mailflare-preview', ...R2_JURISDICTION }],
          kv_namespaces: [
            { binding: 'KV', id: PREVIEW_KV_NAMESPACE_ID },
            { binding: 'CACHE', id: PREVIEW_CACHE_NAMESPACE_ID },
          ],
          durable_objects: { bindings: [{ name: 'REALTIME', class_name: 'RealtimeHub' }] },
          queues: {
            producers: [
              { binding: 'INBOUND_QUEUE', queue: 'mailflare-preview-inbound' },
              { binding: 'OUTBOUND_QUEUE', queue: 'mailflare-preview-outbound' },
              { binding: 'AGENT_QUEUE', queue: 'mailflare-preview-agent' },
            ],
          },
          ratelimits: [
            { name: 'LOGIN_RATE_LIMIT', namespace_id: '1001', simple: { limit: 20, period: 60 } },
            { name: 'AGENT_RATE_LIMIT', namespace_id: '1002', simple: { limit: 120, period: 60 } },
            { name: 'DAV_RATE_LIMIT', namespace_id: '1004', simple: { limit: 600, period: 60 } },
            { name: 'DAV_WRITE_RATE_LIMIT', namespace_id: '1005', simple: { limit: 120, period: 60 } },
          ],
        },
      },
    },
  },

  // The app project type-checks server handlers through Nitro's typed routes, so it needs the same
  // leniency as the server project. The Worker env types live in shared/types/env.d.ts for both.
  typescript: {
    tsConfig: {
      compilerOptions: { noImplicitAny: false, noUncheckedIndexedAccess: false, allowImportingTsExtensions: true },
      // Nuxt includes only `layers/*/app`; the app packages are layers too, so typecheck their screens as well.
      include: ['../packages/*/app/**/*', '../packages/*/app/**/*.vue'],
    },
  },
  eslint: { config: { stylistic: false } },

  hooks: {
    // `nuxt dev` emulates the bindings through wrangler's platform proxy, which needs a wrangler
    // config file. There is none in the repo (the build generates one), so write a local one: the
    // same D1, R2 and KV names as `bun run seed:local` and `bun run preview` (one shared local state
    // in .wrangler/state), and nothing that needs a Cloudflare login. Queue consumers, email, cron
    // and the Durable Object still need `bun run preview`.
    'nitro:config'(config) {
      if (!config.dev) return
      const path = r('./.nuxt/wrangler.dev.json')
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify({
        name: WORKER_NAME,
        compatibility_date: '2026-11-01',
        compatibility_flags: ['nodejs_compat'],
        vars: { CF_EMAIL_WORKER_NAME: WORKER_NAME, APP_URL: 'http://localhost:3000' },
        d1_databases: [{ binding: 'DB', database_name: 'mailflare', database_id: D1_DATABASE_ID }],
        r2_buckets: [{ binding: 'BUCKET', bucket_name: 'mailflare-raw' }],
        kv_namespaces: [{ binding: 'KV', id: KV_NAMESPACE_ID }, { binding: 'CACHE', id: CACHE_NAMESPACE_ID }],
        queues: { producers: ['INBOUND', 'OUTBOUND', 'AGENT'].map(name => ({ binding: `${name}_QUEUE`, queue: `mailflare-${name.toLowerCase()}` })) },
        ratelimits: [
          { name: 'LOGIN_RATE_LIMIT', namespace_id: '1001', simple: { limit: 20, period: 60 } },
          { name: 'AGENT_RATE_LIMIT', namespace_id: '1002', simple: { limit: 120, period: 60 } },
          { name: 'DAV_RATE_LIMIT', namespace_id: '1004', simple: { limit: 600, period: 60 } },
          { name: 'DAV_WRITE_RATE_LIMIT', namespace_id: '1005', simple: { limit: 120, period: 60 } },
        ],
      }, null, 2))
      config.cloudflare = { ...config.cloudflare, dev: { ...config.cloudflare?.dev, configPath: path } }
    },
  },
})
