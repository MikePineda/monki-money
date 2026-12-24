import type { I18n } from '@adonisjs/i18n'
import Category from '#models/category'
import type { DescribedPosting } from '#domain/ledger/posting'
import { isHiddenFrom } from '#domain/ledger/privacy'
import type { HouseholdRef } from '#models/mixins/household_scoped'
import { privacyViewer } from '#services/ledger/privacy_viewer'
import CategoryTransformer from '#transformers/category_transformer'
import type PostingsRepository from '#repositories/postings_repository'

/**
 * What the item and merchant reports read: the household's postings with
 * their words, dated `from`..`to`, WITHOUT the partner's private rows.
 * Unlike the month report (which counts a private amount under the
 * `private` bucket), these reports name a merchant or an item next to
 * every amount, so a private row is left out entirely: not its memo, its
 * payee, its category, nor its amount. The reader's own private rows stay.
 */
export async function visibleDescribedPostings(
  postings: PostingsRepository,
  household: HouseholdRef,
  user: { id: number },
  from: string,
  to: string
): Promise<DescribedPosting[]> {
  const [rows, viewer] = await Promise.all([
    postings.describedBetween(household, from, to),
    privacyViewer(household, user),
  ])
  return rows.filter((row) => !isHiddenFrom(row, viewer))
}

/**
 * Names the categories of report lines in the reader's language (system
 * categories through `categories.<slug>`, like `GET /categories`); a null
 * category (uncategorized) keeps a null name, for the client to label.
 */
export async function nameCategories<Line extends { categoryId: number | null }>(
  household: HouseholdRef,
  lines: Line[],
  i18n?: I18n
): Promise<Array<Line & { name: string | null }>> {
  const ids = [...new Set(lines.map((line) => line.categoryId))].filter(
    (id): id is number => id !== null
  )
  const categories = ids.length
    ? await Category.query()
        .withScopes((scopes) => scopes.forHousehold(household))
        .whereIn('id', ids)
    : []
  const names = new Map(
    categories.map((category) => [
      category.id,
      new CategoryTransformer(category, i18n).toObject().name,
    ])
  )
  return lines.map((line) => ({
    ...line,
    name: line.categoryId === null ? null : (names.get(line.categoryId) ?? null),
  }))
}
