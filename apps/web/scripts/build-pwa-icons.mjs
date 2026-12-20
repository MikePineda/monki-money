#!/usr/bin/env node
/**
 * Rasterises the brand mark (scripts/brand/*.svg: Eme's head on its tile)
 * into the PWA icon set under public/icons, plus public/favicon.ico, and
 * Eme's `hello` pose on the same tile into the push notification icon. Needs
 * `rsvg-convert` (librsvg) on the PATH: `brew install librsvg`
 * (macOS) or `apt-get install librsvg2-bin` (Debian). The outputs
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

/** Fixed colours of the tile (the brand mark's) and of the dark theme's tokens. */
const TILE = '#131715' // ink-1, light theme
const BODY = '#f8fbf9' // surface-0, light theme: the mark's "m"
const MARK = '#5abb88' // accent, dark theme: reads on the dark tile

/**
 * The push notification icon (DESIGN.md, Mascot: Eme): the `hello` pose,
 * coloured as in the dark theme (a light body with a face cut in the tile's
 * colour), on the brand tile, so it reads on light and dark notification
 * shades alike. The pose file uses currentColor and the --mascot-* custom
 * properties; a raster needs fixed colours.
 */
const notification = () => {
  const pose = readFileSync(join(brand, 'mascot', 'hello.svg'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*<svg\b[^>]*>|<\/svg>\s*$/g, '')
    .replaceAll('currentColor', BODY)
    .replaceAll('var(--mascot-face)', TILE)
    .replaceAll('var(--mascot-mark)', MARK)
  if (/var\(|currentColor/.test(pose)) {
    throw new Error('hello.svg uses a colour role the notification icon does not map')
  }
  // The pose spans about (11, 18)-(96, 91) of its 96 box: scaled to 3/4 and
  // centred, it keeps clear of the tile's rounded corners.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <rect width="96" height="96" rx="25.6" fill="${TILE}"/>
  <g transform="translate(9 7.5) scale(0.75)">${pose}</g>
</svg>`
}

const targets = [
  { source: 'mark-any.svg', size: 192, file: 'icon-192.png' },
  { source: 'mark-any.svg', size: 512, file: 'icon-512.png' },
  { source: 'mark-maskable.svg', size: 192, file: 'icon-maskable-192.png' },
  { source: 'mark-maskable.svg', size: 512, file: 'icon-maskable-512.png' },
  { svg: monochrome, size: 512, file: 'icon-monochrome-512.png' },
  // iOS rounds the corners itself and shows transparency as black.
  { source: 'mark-maskable.svg', size: 180, file: 'apple-touch-icon.png' },
  { source: 'mark-any.svg', size: 32, file: 'favicon-32.png' },
  // Push: the icon beside the text; the badge (Android's status bar) is
  // icon-monochrome-512.png, since Android reads only a badge's alpha.
  { svg: notification, size: 192, file: 'notification-192.png' },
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
