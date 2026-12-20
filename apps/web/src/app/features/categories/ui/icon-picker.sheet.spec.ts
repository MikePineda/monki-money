import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog'
import { TestBed } from '@angular/core/testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { CATEGORY_ICON_CHOICES } from '../../../shared/icons/category-icons'
import en from '../i18n/en.json'
import es from '../i18n/es.json'
import { IconPickerSheetComponent, type IconPickerData } from './icon-picker.sheet'

const FOOD = [
  'beef',
  'drumstick',
  'fish',
  'apple',
  'banana',
  'cherry',
  'carrot',
  'milk',
  'cup-soda',
  'glass-water',
]

describe('IconPickerSheetComponent', () => {
  let close: ReturnType<typeof vi.fn>

  async function render(lang: 'en' | 'es' = 'en') {
    close = vi.fn()
    const data: IconPickerData = { title: 'Icon for Groceries', selected: 'shopping-cart' }
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang })],
      providers: [
        i18nTestingProviders(),
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { close } },
      ],
    })
    const fixture = TestBed.createComponent(IconPickerSheetComponent)
    await fixture.whenStable()
    return { fixture, root: fixture.nativeElement as HTMLElement }
  }

  function option(root: HTMLElement, icon: string): HTMLElement | null {
    return root.querySelector(`[data-icon-option="${icon}"]`)
  }

  it('test_food_glyphs_are_offered_next_to_the_other_food', async () => {
    const { root } = await render()

    const offered = [...root.querySelectorAll('[data-icon-option]')].map((item) =>
      item.getAttribute('data-icon-option')
    )
    expect(offered).toEqual(expect.arrayContaining(FOOD))
    // Grouped: every food glyph sits between the cutlery and the beer.
    const start = offered.indexOf('utensils')
    const end = offered.indexOf('beer')
    for (const icon of FOOD) {
      expect(offered.indexOf(icon)).toBeGreaterThan(start)
      expect(offered.indexOf(icon)).toBeLessThan(end)
    }
  })

  it('test_every_choice_has_a_name_in_both_languages', () => {
    for (const catalog of [en, es]) {
      const names = catalog.icons.names as Record<string, string>
      expect(CATEGORY_ICON_CHOICES.filter((icon) => !names[icon]?.trim())).toEqual([])
      expect(Object.keys(names).sort()).toEqual([...CATEGORY_ICON_CHOICES].sort())
    }
  })

  it('test_each_option_is_announced_by_its_translated_name', async () => {
    const english = await render('en')
    await vi.waitFor(() =>
      expect(option(english.root, 'beef')?.getAttribute('aria-label')).toBe('Icon: Steak')
    )
    expect(option(english.root, 'shopping-cart')?.getAttribute('aria-label')).toBe(
      'Icon: Shopping cart'
    )

    TestBed.resetTestingModule()
    const spanish = await render('es')
    await vi.waitFor(() =>
      expect(option(spanish.root, 'beef')?.getAttribute('aria-label')).toBe('Ícono: Carne')
    )
    expect(option(spanish.root, 'glass-water')?.getAttribute('aria-label')).toBe('Ícono: Agua')
  })

  it('test_choosing_closes_with_the_icon_name', async () => {
    const { root } = await render()

    option(root, 'fish')?.click()

    expect(close).toHaveBeenCalledExactlyOnceWith('fish')
  })
})
