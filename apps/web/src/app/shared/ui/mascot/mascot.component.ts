import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import { MASCOT_SIZES, MASCOT_SPRITE_URL, type MascotPose, type MascotSize } from './mascot-poses'

/**
 * The brand mascot, one pose from the sprite (public/sprite/mascot.svg):
 * 96px by default, 48 (`sm`) or 144 (`lg`) when asked.
 *
 * Eme (DESIGN.md, Mascot: Eme). Colours come from tokens only: the body is
 * `currentColor` (`ink-1`), and the art's other roles read the --mascot-*
 * custom properties mapped on the host, so the figure inverts cleanly in
 * the dark theme without new art.
 *
 * Decorative by default (hidden from assistive tech). With a `label`, a
 * translated string from the caller, it is an image with that name.
 * `animate` plays the shared fade-in once, only without reduced motion.
 */
@Component({
  selector: 'app-mascot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke-linecap="round"
      stroke-linejoin="round"
      [attr.width]="px()"
      [attr.height]="px()"
      [attr.data-pose]="pose()"
    >
      <use [attr.href]="href()" />
    </svg>
  `,
  // Component styles rather than utilities: they ship in the lazy chunks
  // that use the mascot instead of the global stylesheet (initial bundle).
  styles: `
    /* The token each art colour role maps to (scripts/brand/mascot/README.md). */
    :host {
      --mascot-face: var(--surface-0);
      --mascot-mark: var(--accent);
      --mascot-quiet: var(--ink-3);
    }

    /* The shared fade-in (styles.css), never under reduced motion. */
    @media (prefers-reduced-motion: no-preference) {
      :host(.mascot-enter) {
        animation: fade-in var(--duration-sheet-in) var(--ease-standard) both;
      }
    }
  `,
  host: {
    'class': 'inline-flex shrink-0 text-ink-1',
    '[class.mascot-enter]': 'animate()',
    '[attr.role]': 'label() ? "img" : null',
    '[attr.aria-label]': 'label() || null',
    '[attr.aria-hidden]': 'label() ? null : "true"',
  },
})
export class MascotComponent {
  readonly pose = input.required<MascotPose>()
  readonly size = input<MascotSize>('md')
  readonly label = input('')
  readonly animate = input(false)

  protected readonly px = computed(() => MASCOT_SIZES[this.size()])
  protected readonly href = computed(() => `${MASCOT_SPRITE_URL}#${this.pose()}`)
}
