import { TestBed } from '@angular/core/testing'
import { MascotComponent } from './mascot.component'
import { MASCOT_POSES, type MascotPose, type MascotSize } from './mascot-poses'

async function render(inputs: {
  pose: MascotPose
  size?: MascotSize
  label?: string
  animate?: boolean
}) {
  const fixture = TestBed.createComponent(MascotComponent)
  for (const [name, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(name, value)
  }
  await fixture.whenStable()
  const host = fixture.nativeElement as HTMLElement
  return { host, svg: host.querySelector('svg') as SVGElement }
}

describe('MascotComponent', () => {
  it('test_references_the_pose_symbol_in_the_mascot_sprite', async () => {
    for (const pose of MASCOT_POSES) {
      const { svg } = await render({ pose })

      expect(svg.querySelector('use')?.getAttribute('href')).toBe(`/sprite/mascot.svg#${pose}`)
      expect(svg.getAttribute('data-pose')).toBe(pose)
    }
  })

  it('test_is_96px_by_default_and_48_or_144_when_asked', async () => {
    expect((await render({ pose: 'hello' })).svg.getAttribute('width')).toBe('96')
    expect((await render({ pose: 'hello', size: 'sm' })).svg.getAttribute('height')).toBe('48')
    expect((await render({ pose: 'hello', size: 'lg' })).svg.getAttribute('width')).toBe('144')
  })

  it('test_paints_the_body_in_ink_1_and_leaves_every_shape_its_own_paint', async () => {
    const { host, svg } = await render({ pose: 'hello' })

    // currentColor is the body; the face, mark and quiet roles map to tokens in the styles.
    expect(host.classList).toContain('text-ink-1')
    expect(svg.getAttribute('fill')).toBe('none')
    expect(svg.hasAttribute('stroke')).toBe(false)
  })

  it('test_is_decorative_without_a_label', async () => {
    const { host, svg } = await render({ pose: 'sleeping' })

    expect(host.getAttribute('aria-hidden')).toBe('true')
    expect(host.hasAttribute('role')).toBe(false)
    expect(host.hasAttribute('aria-label')).toBe(false)
    expect(svg.getAttribute('aria-hidden')).toBe('true')
  })

  it('test_is_an_image_named_by_its_label', async () => {
    const { host } = await render({ pose: 'oops', label: 'Something went wrong' })

    expect(host.getAttribute('role')).toBe('img')
    expect(host.getAttribute('aria-label')).toBe('Something went wrong')
    expect(host.hasAttribute('aria-hidden')).toBe(false)
  })

  it('test_plays_the_entrance_only_when_asked', async () => {
    // The class's animation sits behind prefers-reduced-motion: no-preference.
    expect((await render({ pose: 'hello' })).host.classList).not.toContain('mascot-enter')
    expect((await render({ pose: 'hello', animate: true })).host.classList).toContain(
      'mascot-enter'
    )
  })
})
