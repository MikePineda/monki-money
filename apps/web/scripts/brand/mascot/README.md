# Mascot sources

Eme, the mascot (`docs/design/DESIGN.md`, Mascot: Eme): the "m" of the brand
mark with its eyes open. One SVG per pose, named after the pose: `hello.svg`,
`searching.svg`, `celebrating.svg`, `sleeping.svg`, `oops.svg` (the list lives
in `src/app/shared/ui/mascot/mascot-poses.ts`).

`npm run mascot -w @monkimoney/web` validates every file and compiles them
into `public/sprite/mascot.svg` (committed, prefetched by the service worker).
`<app-mascot pose="hello" />` renders a pose at 48, 96 or 144 px.

## The character

Every pose draws the same head; only the eyes, the arms, the legs, a tilt and
small props change.

- **Head**: `<rect x="18" y="18" width="60" height="60" rx="16">` in the body
  colour, with round ears `r="7.5"` at (14, 42) and (82, 42) behind it.
- **The "m"**: `M30 62V44a9 9 0 0 1 18 0v18M48 44a9 9 0 0 1 18 0v18`, stroke
  6, in the face colour. The brand mark (`scripts/brand/mark-*.svg`) is this
  "m" and the eyes, scaled onto the tile.
- **Eyes**: one inside each arch, centred at (39, 47) and (57, 47). Dots are
  `r="3"`; arcs, dashes and chevrons use stroke 3 and stay inside the arch
  (anything thinner or wider clogs at 48 px).
- **Limbs**: strokes of 6 in the body colour, drawn before the head so the
  head covers the joints. Arms leave the head below the ears.
- **No mouth.** Expression lives in the eyes, the arms, a tilt and props.

## Rules (the build fails on any violation)

- **viewBox `0 0 96 96`** on the root `<svg>`, the same for every pose. Keep
  the character inside it with a little air; 96 is the `md` size, so one unit
  is one CSS pixel there (half at `sm`, 1.5 at `lg`).
- **Paint**: the referencing `<svg>` sets only `fill="none"` and round caps
  and joins, so every shape declares its own `fill` or `stroke` and
  `stroke-width`.
- **Colour comes only from these roles**, so light and dark both work (the
  figure inverts in dark: a light body with a dark face):
  - `currentColor`, the **body** (head, ears, limbs, prop outlines), token
    `ink-1`, as a `fill` or `stroke` attribute, or `none`;
  - three custom properties, only inside a `style` attribute (browsers ignore
    `var()` in presentation attributes):

    | Property         | Role                                  | Token       |
    | ---------------- | ------------------------------------- | ----------- |
    | `--mascot-face`  | the "m", the eyes, a lens             | `surface-0` |
    | `--mascot-mark`  | small marks around Eme: sparkle, wave | `accent`    |
    | `--mascot-quiet` | quiet marks: a "z", a drop            | `ink-3`     |

    Example: `<path d="M30 62V44" style="stroke: var(--mascot-face)" stroke-width="6" />`.
    The mapping lives in `mascot.component.ts`. Never a person or status colour.

- **Not allowed**: raw colours (hex, `rgb()`, `hsl()`, named colours),
  `id`, `class`, `href`, `<style>`, `<script>`, `<image>`, `<use>`,
  `<symbol>`, gradients or anything else that needs an `id` reference, and
  event handler attributes. Comments are dropped from the sprite.

## Changing the art

1. Edit the pose file (keep the names and the shared head).
2. Run `npm run mascot -w @monkimoney/web` and fix whatever it reports.
3. Look at every pose at 48, 96 and 144 px in both themes on `/__kit`, then
   commit the sources and `public/sprite/mascot.svg` together (a spec fails
   when they disagree).

A new pose: add its name to `MASCOT_POSES`, add its file here, rebuild.
