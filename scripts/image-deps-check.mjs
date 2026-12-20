/**
 * Runs INSIDE the production image (scripts/image-smoke.sh pipes it to node):
 * walks the API's production dependencies and theirs, resolving each one the
 * way Node does, from the package that asks for it. A package npm nested in a
 * workspace's own node_modules is only found when that folder is in the image.
 * Optional dependencies and peers are skipped: the image leaves them out on
 * purpose.
 */
import { readFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const appManifest = join(process.cwd(), 'package.json')
const missing = []
const seen = new Set([appManifest])
const queue = [appManifest]

while (queue.length > 0) {
  const manifest = queue.pop()
  const {
    name,
    dependencies = {},
    optionalDependencies = {},
  } = JSON.parse(readFileSync(manifest, 'utf8'))
  for (const dependency of Object.keys(dependencies)) {
    if (dependency in optionalDependencies) continue
    let found
    try {
      found = findPackageJSON(dependency, pathToFileURL(manifest))
    } catch {
      found = undefined
    }
    if (!found) {
      missing.push(`${dependency} (needed by ${name})`)
    } else if (!seen.has(found)) {
      seen.add(found)
      queue.push(found)
    }
  }
}

// Its binary is an optional dependency the Dockerfile copies by hand.
await import('sharp').catch((error) => missing.push(`sharp does not load: ${error.message}`))

if (missing.length > 0) {
  console.error(`missing from the image:\n  ${missing.join('\n  ')}`)
  process.exit(1)
}
console.log(`${seen.size - 1} production packages resolve`)
