import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { i18nTesting, i18nTestingProviders } from '../../../testing/i18n-testing'
import LegalPage, { type LegalDocument } from './legal.page'

describe('LegalPage', () => {
  async function render(document: LegalDocument, lang: 'en' | 'es' = 'en') {
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang })],
      providers: [i18nTestingProviders(), provideRouter([])],
    })
    const fixture = TestBed.createComponent(LegalPage)
    fixture.componentRef.setInput('document', document)
    fixture.detectChanges()
    await fixture.whenStable()
    return fixture.nativeElement as HTMLElement
  }

  it('test_the_privacy_policy_says_what_a_connected_assistant_reads_and_where_it_goes', async () => {
    const root = await render('privacy')

    const paragraph = root.querySelector('[data-testid="legal.extra"]')?.textContent ?? ''
    expect(paragraph).toContain('Connected assistants')
    expect(paragraph).toContain('including your own private movements in full')
    expect(paragraph).toContain(
      "Of your partner's private ones it receives only the date, amount, account, who paid and technical details such as status, never the merchant, notes, category or tags."
    )
    expect(paragraph).toContain("that provider's terms")
    expect(paragraph).toContain('disconnect it at any time in Settings')
  })

  it('test_the_paragraph_is_in_spanish_too', async () => {
    const root = await render('privacy', 'es')

    const paragraph = root.querySelector('[data-testid="legal.extra"]')?.textContent ?? ''
    expect(paragraph).toContain('Asistentes conectados')
    expect(paragraph).toContain('incluidos tus movimientos privados completos.')
    expect(paragraph).toContain(
      'De los privados de tu pareja solo recibe fecha, monto, cuenta, quién pagó y datos técnicos como el estado, nunca el comercio, las notas, la categoría ni las etiquetas.'
    )
  })

  it('test_the_terms_have_no_assistants_paragraph', async () => {
    const root = await render('terms')

    expect(root.querySelector('[data-testid="legal.terms"]')).not.toBeNull()
    expect(root.querySelector('[data-testid="legal.extra"]')).toBeNull()
  })
})
