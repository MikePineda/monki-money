/**
 * The mascot poses the app ships, as one SVG sprite (public/sprite/mascot.svg)
 * built from scripts/brand/mascot/<pose>.svg. To add a pose: add its name
 * here, draw scripts/brand/mascot/<pose>.svg (rules in that folder's
 * README), run `npm run mascot -w @monkimoney/web`, and commit the sprite.
 */
export const MASCOT_POSES = ['hello', 'searching', 'celebrating', 'sleeping', 'oops'] as const

export type MascotPose = (typeof MASCOT_POSES)[number]

/** Rendered sizes in px: sm 48, md 96 (the art's native size), lg 144. */
export const MASCOT_SIZES = { sm: 48, md: 96, lg: 144 } as const

export type MascotSize = keyof typeof MASCOT_SIZES

/** Public URL of the sprite, served from public/ and prefetched by the service worker. */
export const MASCOT_SPRITE_URL = '/sprite/mascot.svg'
