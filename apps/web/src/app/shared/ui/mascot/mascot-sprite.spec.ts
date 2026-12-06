import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MASCOT_VIEWBOX,
  buildMascotSprite,
  validateMascotSource,
} from '../../../../../scripts/mascot-sprite.mjs'
import { MASCOT_POSES } from './mascot-poses'

const svg = (body: string, viewBox = MASCOT_VIEWBOX) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`

describe('mascot source rules', () => {
  it('test_a_source_painted_with_current_color_and_mascot_properties_is_valid', () => {
    const source = svg(
      '<!-- provisional --><circle cx="48" cy="48" r="20" style="fill: var(--mascot-fill)" />' +
        '<path d="M40 56h16" stroke="currentColor" fill="none" />'
    )

    expect(validateMascotSource('hello', source)).toEqual([])
  })

  it('test_rejects_a_source_with_another_view_box', () => {
    const errors = validateMascotSource('hello', svg('<path d="M0 0h1" />', '0 0 24 24'))

    expect(errors.join()).toContain('viewBox')
  })

  it('test_rejects_raw_hex_colours_anywhere', () => {
    expect(validateMascotSource('a', svg('<path d="M0 0" fill="#c0ffee" />'))).not.toEqual([])
    expect(validateMascotSource('b', svg('<path d="M0 0" style="stroke:#abc" />'))).not.toEqual([])
  })

  it('test_rejects_named_and_functional_colours', () => {
    expect(validateMascotSource('a', svg('<path d="M0 0" fill="red" />'))).not.toEqual([])
    expect(
      validateMascotSource('b', svg('<path d="M0 0" style="fill: rgb(0, 0, 0)" />'))
    ).not.toEqual([])
  })

  it('test_rejects_custom_properties_outside_the_mascot_set', () => {
    const errors = validateMascotSource('a', svg('<path d="M0 0" style="fill: var(--ink-1)" />'))

    expect(errors.join()).toContain('--mascot-fill')
  })

  it('test_rejects_var_in_a_presentation_attribute_because_browsers_ignore_it', () => {
    const source = svg('<path d="M0 0" fill="var(--mascot-fill)" />')

    expect(validateMascotSource('a', source)).not.toEqual([])
  })

  it('test_rejects_ids_scripts_styles_and_references', () => {
    expect(validateMascotSource('a', svg('<g id="x" />'))).not.toEqual([])
    expect(validateMascotSource('b', svg('<script>alert(1)</script>'))).not.toEqual([])
    expect(validateMascotSource('c', svg('<style>path{}</style>'))).not.toEqual([])
    expect(validateMascotSource('d', svg('<use href="/other.svg" />'))).not.toEqual([])
  })

  it('test_the_build_refuses_invalid_sources_and_names_every_violation', () => {
    const build = () =>
      buildMascotSprite({
        hello: svg('<path d="M0 0" fill="#000" />'),
        oops: svg('<path d="M0 0" />', '0 0 10 10'),
      })

    expect(build).toThrow(/hello[\s\S]*oops/)
  })
})

describe('mascot sprite', () => {
  const sprite = readFileSync(join(process.cwd(), 'public/sprite/mascot.svg'), 'utf8')
  const sources = Object.fromEntries(
    MASCOT_POSES.map((pose) => [
      pose,
      readFileSync(join(process.cwd(), `scripts/brand/mascot/${pose}.svg`), 'utf8'),
    ])
  )

  it('test_every_pose_has_a_valid_source', () => {
    const errors = MASCOT_POSES.flatMap((pose) => validateMascotSource(pose, sources[pose] ?? ''))

    expect(errors).toEqual([])
  })

  it('test_every_pose_has_a_symbol_with_the_shared_view_box', () => {
    const missing = MASCOT_POSES.filter(
      (pose) => !sprite.includes(`<symbol id="${pose}" viewBox="${MASCOT_VIEWBOX}">`)
    )

    expect(missing).toEqual([])
  })

  it('test_the_committed_sprite_matches_its_sources', () => {
    // Fails when a source changed without `npm run mascot -w @monkimoney/web`.
    expect(sprite).toBe(buildMascotSprite(sources))
  })
})
