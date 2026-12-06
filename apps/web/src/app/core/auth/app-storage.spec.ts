import { INSTALL_CARD_DISMISSED_KEY } from '../pwa/install-card'
import { LANG_STORAGE_KEY } from '../i18n/lang.store'
import { THEME_STORAGE_KEY } from '../theme/theme.store'
import { clearAppStorage } from './app-storage'

describe('clearAppStorage', () => {
  afterEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('test_logout_forgets_the_users_data_but_keeps_the_devices_preferences', () => {
    localStorage.setItem('mm:draft', 'personal')
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    localStorage.setItem(LANG_STORAGE_KEY, 'es')
    localStorage.setItem(INSTALL_CARD_DISMISSED_KEY, '1')
    sessionStorage.setItem('mm:wizard', 'step-2')

    clearAppStorage(window)

    expect(localStorage.getItem('mm:draft')).toBeNull()
    expect(sessionStorage.getItem('mm:wizard')).toBeNull()
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(localStorage.getItem(LANG_STORAGE_KEY)).toBe('es')
    expect(localStorage.getItem(INSTALL_CARD_DISMISSED_KEY)).toBe('1')
  })
})
