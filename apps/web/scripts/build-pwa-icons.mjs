#!/usr/bin/env node
/**
 * Rasterises the brand mark (scripts/brand/*.svg: Eme's head on its tile)
 * into the PWA icon set under public/icons, plus public/favicon.ico. Needs
 * `rsvg-convert` (librsvg) on the PATH: `brew install librsvg`. The outputs
 * are committed, so this only runs when the mark changes.
 *
 *   node scripts/build-pwa-icons.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const brand = join(root, 'scripts', 'brand')
const out = join(root, 'public', 'icons')

/**
 * The monochrome icon is the maskable mark without its field: the "m" and
 * the eyes on transparency, inside the same safe zone. Platforms use only
 * its alpha and paint it in their own colour.
 */
const monochrome = () =>
  readFileSync(join(brand, 'mark-maskable.svg'), 'utf8').replace(/<rect\b[^>]*\/>/, '')

const targets = [
  { source: 'mark-any.svg', size: 192, file: 'icon-192.png' },
  { source: 'mark-any.svg', size: 512, file: 'icon-512.png' },
  { source: 'mark-maskable.svg', size: 192, file: 'icon-maskable-192.png' },
  { source: 'mark-maskable.svg', size: 512, file: 'icon-maskable-512.png' },
  { svg: monochrome, size: 512, file: 'icon-monochrome-512.png' },
  // iOS rounds the corners itself and shows transparency as black.
  { source: 'mark-maskable.svg', size: 180, file: 'apple-touch-icon.png' },
  { source: 'mark-any.svg', size: 32, file: 'favicon-32.png' },
]

const rasterise = ({ source, svg, size }, output) =>
  execFileSync(
    'rsvg-convert',
    ['--width', String(size), '--height', String(size), '--output', output].concat(
      source ? [join(brand, source)] : []
    ),
    svg ? { input: svg() } : {}
  )

mkdirSync(out, { recursive: true })
for (const target of targets) {
  rasterise(target, join(out, target.file))
  console.log(`icons/${target.file} (${target.size}px)`)
}

// favicon.ico: the 32px PNG in an ICO container (one PNG-encoded entry),
// for browsers that ask for /favicon.ico on their own.
const png = readFileSync(join(out, 'favicon-32.png'))
const header = Buffer.alloc(22)
header.writeUInt16LE(0, 0) // reserved
header.writeUInt16LE(1, 2) // type: icon
header.writeUInt16LE(1, 4) // one image
header.writeUInt8(32, 6) // width
header.writeUInt8(32, 7) // height
header.writeUInt8(0, 8) // no palette
header.writeUInt8(0, 9) // reserved
header.writeUInt16LE(1, 10) // colour planes
header.writeUInt16LE(32, 12) // bits per pixel
header.writeUInt32LE(png.length, 14) // image size
header.writeUInt32LE(22, 18) // image offset
writeFileSync(join(root, 'public', 'favicon.ico'), Buffer.concat([header, png]))
console.log('favicon.ico (32px)')
