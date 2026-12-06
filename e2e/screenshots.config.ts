import { defineConfig } from '@playwright/test'
import suite from './playwright.config.ts'

/**
 * Design QA captures, not tests: the screens Eme appears on, at 390 x 844 in
 * both themes and both languages, written to docs/design/qa/eme/. Never part
 * of `npm run e2e`; run them against the E2E stack (synthetic seed only) with
 * `npm run e2e -- -- --config=screenshots.config.ts`.
 */
export default defineConfig({
  ...suite,
  testDir: './screenshots',
  testMatch: '*.shots.ts',
  projects: suite.projects?.filter((project) => project.name === 'mobile-chromium'),
})
