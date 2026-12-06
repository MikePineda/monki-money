import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import { MASCOT_SIZES, MASCOT_SPRITE_URL, type MascotPose, type MascotSize } from './mascot-poses'

/**
 * The brand mascot, one pose from the sprite (public/sprite/mascot.svg):
 * 96px by default, 48 (`sm`) or 144 (`lg`) when asked.
 *
 * Colours come from tokens only: the line is `currentColor` (`ink-2`), and
 * the art's fills read the --mascot-* custom properties mapped on the host,
 * so both themes work without new art.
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
      stroke="currentColor"
      stroke-width="3"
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
      --mascot-fill: var(--surface-2);
      --mascot-fill-soft: var(--surface-1);
      --mascot-accent: var(--accent-soft);
    }

    /* The shared fade-in (styles.css), never under reduced motion. */
    @media (prefers-reduced-motion: no-preference) {
      :host(.mascot-enter) {
        animation: fade-in var(--duration-sheet-in) var(--ease-standard) both;
      }
    }
  `,
  host: {
    'class': 'inline-flex shrink-0 text-ink-2',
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
