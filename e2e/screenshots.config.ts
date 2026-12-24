import { defineConfig } from '@playwright/test'
import suite from './playwright.config.ts'

/**
 * Design QA captures, not tests (`screenshots/*.shots.ts`): the screens Eme
 * appears on (docs/design/qa/eme/), Settings (qa/settings/), the MCP
 * connector (qa/mcp/, qa/mcp-write/, qa/mcp-edit-parity/, qa/mcp-imports/)
 * and item and merchant insights (qa/item-merchant-insights/), at 390 x 844 in both themes. Never part of
 * `npm run e2e`; run them against the E2E stack (synthetic seed only) with
 * `npm run e2e -- -- --config=screenshots.config.ts` (a file path after it
 * runs one set).
 */
export default defineConfig({
  ...suite,
  testDir: './screenshots',
  testMatch: '*.shots.ts',
  projects: suite.projects?.filter((project) => project.name === 'mobile-chromium'),
})
