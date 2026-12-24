import { provideTranslocoScope } from '@jsverse/transloco'

/** The `merchants` catalogue (the merchant screen). */
export function provideMerchantsScope() {
  return provideTranslocoScope({
    scope: 'merchants',
    loader: { en: () => import('./i18n/en.json'), es: () => import('./i18n/es.json') },
  })
}
