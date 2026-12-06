# Mascot sources

One SVG per pose, named after the pose: `hello.svg`, `searching.svg`,
`celebrating.svg`, `sleeping.svg`, `oops.svg` (the list lives in
`src/app/shared/ui/mascot/mascot-poses.ts`). The files here today are
**provisional placeholders**; the final art replaces them one for one.

`npm run mascot -w @monkimoney/web` validates every file and compiles them
into `public/sprite/mascot.svg` (committed, prefetched by the service worker).
`<app-mascot pose="hello" />` renders a pose at 48, 96 or 144 px.

## Rules (the build fails on any violation)

- **viewBox `0 0 96 96`** on the root `<svg>`, the same for every pose. Keep
  the character inside it with a little air; 96 is the `md` size, so one unit
  is one CSS pixel there (half at `sm`, 1.5 at `lg`).
- **Line**: the referencing `<svg>` sets `stroke="currentColor"`,
  `stroke-width="3"`, round caps and joins, and `fill="none"`; shapes inherit
  them. A shape may override `stroke-width` or set `stroke="none"`.
- **Colour comes only from these**, so light and dark both work:
  - `currentColor` (the line colour, token `ink-2`), as a `fill` or `stroke`
    attribute, or `none`;
  - three custom properties, only inside a `style` attribute (browsers ignore
    `var()` in presentation attributes):

    | Property             | Role                       | Token today   |
    | -------------------- | -------------------------- | ------------- |
    | `--mascot-fill`      | main body / fur            | `surface-2`   |
    | `--mascot-fill-soft` | face, muzzle, inner shapes | `surface-1`   |
    | `--mascot-accent`    | one small highlight        | `accent-soft` |

    Example: `<circle cx="48" cy="48" r="28" style="fill: var(--mascot-fill)" />`.
    The mapping lives in `mascot.component.ts`.

- **Not allowed**: raw colours (hex, `rgb()`, `hsl()`, named colours),
  `id`, `class`, `href`, `<style>`, `<script>`, `<image>`, `<use>`,
  `<symbol>`, gradients or anything else that needs an `id` reference, and
  event handler attributes. Comments are dropped from the sprite.

## Swapping in the final art

1. Export each pose as a plain SVG with the viewBox above and replace the
   file of the same name here (keep the names).
2. Repaint flat colours with `currentColor` and the three properties above
   (most exports need a find-and-replace of their hex values).
3. Run `npm run mascot -w @monkimoney/web` and fix whatever it reports.
4. Check every pose in both themes on `/__kit`, then commit the sources and
   `public/sprite/mascot.svg` together (a spec fails when they disagree).

A new pose: add its name to `MASCOT_POSES`, add its file here, rebuild.
