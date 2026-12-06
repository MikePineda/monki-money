#!/usr/bin/env node
/**
 * Builds public/sprite/mascot.svg from scripts/brand/mascot/<pose>.svg, one
 * <symbol id="pose"> per name listed in src/app/shared/ui/mascot/mascot-poses.ts.
 * Every source is validated first (viewBox, no raw colours: see the README in
 * scripts/brand/mascot); the build fails listing every violation.
 *
 *   npm run mascot -w @monkimoney/web
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildMascotSprite } from './mascot-sprite.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = join(root, 'scripts', 'brand', 'mascot')

const posesSource = readFileSync(join(root, 'src/app/shared/ui/mascot/mascot-poses.ts'), 'utf8')
const listBody = /MASCOT_POSES = \[([\s\S]*?)\] as const/.exec(posesSource)?.[1]
if (!listBody) {
  throw new Error('MASCOT_POSES not found in mascot-poses.ts')
}
const poses = [...listBody.matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1])

const files = new Set(readdirSync(sourceDir).filter((file) => file.endsWith('.svg')))
const missing = poses.filter((pose) => !files.has(`${pose}.svg`))
const extra = [...files].filter((file) => !poses.includes(file.replace(/\.svg$/, '')))
if (missing.length > 0 || extra.length > 0) {
  throw new Error(
    `Mascot sources and MASCOT_POSES disagree. Missing: ${missing.join(', ') || 'none'}. ` +
      `Not listed: ${extra.join(', ') || 'none'}.`
  )
}

const sources = Object.fromEntries(
  poses.map((pose) => [pose, readFileSync(join(sourceDir, `${pose}.svg`), 'utf8')])
)
const sprite = buildMascotSprite(sources)

const outDir = join(root, 'public', 'sprite')
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'mascot.svg'), sprite)
console.log(`sprite/mascot.svg: ${poses.length} poses`)
