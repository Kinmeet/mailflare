// Pure helpers of scripts/generate-route-stubs.mjs, kept apart so tests can import them.

/**
 * Reads upstream's `src/routes.ts`: `import * as name from "./routes/..."` lines and a default export object whose
 * entries are `"path": name` or the shorthand `name` (path = name). Anything else in the file is an error, so a
 * routes file the generator cannot read never silently drops routes.
 */
export function parseRoutesFile(source, file = 'routes.ts') {
  const imports = new Map()
  for (const match of source.matchAll(/^import\s+\*\s+as\s+(\w+)\s+from\s+["']([^"']+)["'];?\s*$/gm)) imports.set(match[1], match[2])
  const body = source.match(/export\s+default\s+\{([\s\S]*?)\}\s*(?:satisfies[^;]*)?;?\s*$/)
  if (!body) throw new Error(`${file}: no \`export default { ... }\` of routes`)
  const routes = []
  for (const raw of body[1].split(/,\s*(?:\n|$)|\n/)) {
    const entry = raw.replace(/\/\/.*$/, '').trim().replace(/,$/, '')
    if (!entry) continue
    const pair = entry.match(/^(?:"([^"]+)"|'([^']+)'|(\w+))\s*:\s*(\w+)$/)
    const path = pair ? (pair[1] ?? pair[2] ?? pair[3]) : entry
    const name = pair ? pair[4] : entry
    if (!/^[\w[\].\-/]+$/.test(path) || !imports.has(name)) throw new Error(`${file}: cannot read the route entry \`${entry}\``)
    routes.push({ path, module: imports.get(name) })
  }
  return routes
}
