# Pinned Lucide drawings

`scripts/build-icon-sprite.mjs` takes an icon from this folder instead of the
pinned `lucide-static` package when a file with its name is here. Each file
is the drawing from lucide-static 1.59.0 (ISC), kept because a later release
redrew it noticeably and the app's screens were designed around the old one:

| Icon         | What changed in lucide-static 1.90.0               |
| ------------ | -------------------------------------------------- |
| `link`       | Redrawn as two separate halves with a diagonal bar |
| `send`       | The paper plane gets rounded corners and a new tip |
| `smartphone` | The body narrows from 14 to 12 units               |

Every other icon in the sprite follows `lucide-static`. Before removing a
file, render both drawings side by side and check the screens that use it.
