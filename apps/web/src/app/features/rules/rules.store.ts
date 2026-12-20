import { Injectable, computed, inject, resource, signal } from '@angular/core'
import type { LinkedHolder, LinkedHolderAccount, MerchantRule } from '../../core/api/api-types'
import { failureMessage } from '../../core/api/error-messages'
import { toApiError } from '../../core/api/http-errors'
import { loadFailureOf, type LoadFailure } from '../../core/api/load-failure'
import { HouseholdDirectory } from '../../core/household/household-directory.store'
import { MonthStore } from '../../core/month/month.store'
import { ToastStore } from '../../core/ui/toast.store'
import { RulesApi } from './data-access/rules.api'
import { ruleInput, rulePatch, type RuleDraft } from './rule-draft'

/**
 * State of the rules screen `/settings/rules`: the household's merchant
 * rules (highest priority first), creating one (it goes first) or editing
 * one (its row changes in place), deleting one (optimistic, restored if
 * the API refuses) and applying one to the transactions still in review,
 * which reports how many it categorized. A saved rule with a category
 * offers that apply as the toast's action. Saving changes no movement, so
 * only applying invalidates the months (all of them). It also loads the
 * linked holders on their own (a failure there leaves the rules alone) and
 * forgets one (holder, account) pair the same optimistic way; a holder with
 * no account left leaves the list. Provided by the page.
 */
@Injectable()
export class RulesStore {
  private readonly api = inject(RulesApi)
  private readonly toasts = inject(ToastStore)
  private readonly months = inject(MonthStore)
  readonly directory = inject(HouseholdDirectory)

  readonly list = resource({ loader: () => this.api.list() })
  /** Rules removed on screen while their delete is on its way. */
  private readonly removed = signal<ReadonlySet<number>>(new Set())
  /** The rule being applied (its row shows a spinner). */
  readonly applying = signal<number | null>(null)

  readonly rules = computed<MerchantRule[]>(() => {
    const removed = this.removed()
    return (this.list.hasValue() ? this.list.value() : []).filter((rule) => !removed.has(rule.id))
  })
  readonly firstLoad = computed(() => !this.list.hasValue() && this.list.isLoading())
  readonly failed = computed(() => this.list.status() === 'error')
  /** Why the list did not load; read it while `failed()`. */
  readonly failure = computed<LoadFailure>(() => loadFailureOf(this.list.error()))

  readonly holderList = resource({ loader: () => this.api.linkedHolders() })
  /** Linked holder pairs removed on screen while their delete is on its way. */
  private readonly forgotten = signal<ReadonlySet<number>>(new Set())

  readonly holders = computed<LinkedHolder[]>(() => {
    const forgotten = this.forgotten()
    return (this.holderList.hasValue() ? this.holderList.value() : [])
      .map((holder) => ({
        ...holder,
        accounts: holder.accounts.filter((pair) => !forgotten.has(pair.id)),
      }))
      .filter((holder) => holder.accounts.length > 0)
  })
  readonly holdersFirstLoad = computed(
    () => !this.holderList.hasValue() && this.holderList.isLoading()
  )
  readonly holdersFailed = computed(() => this.holderList.status() === 'error')

  constructor() {
    void this.directory.load().catch(() => undefined)
  }

  retry(): void {
    this.list.reload()
  }

  retryHolders(): void {
    this.holderList.reload()
  }

  /**
   * Creates a rule (`rule` null) or saves the changes of one; rejects with
   * what the API refused (a 422 carries the field errors for the form).
   */
  async save(rule: MerchantRule | null, draft: RuleDraft): Promise<MerchantRule> {
    const saved = rule
      ? await this.api.update(rule.id, rulePatch(rule, draft))
      : await this.api.create(ruleInput(draft))
    this.list.value.update((rules) =>
      rule
        ? (rules ?? []).map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...(rules ?? [])]
    )
    this.offerApply(saved)
    return saved
  }

  async remove(rule: MerchantRule): Promise<boolean> {
    this.removed.update((current) => new Set([...current, rule.id]))
    try {
      await this.api.remove(rule.id)
      this.list.value.update((rules) => (rules ?? []).filter((item) => item.id !== rule.id))
      /** t(rules.toast.deleted) */
      this.toasts.show({ messageKey: 'rules.toast.deleted' })
      return true
    } catch (error) {
      this.fail(error)
      return false
    } finally {
      this.removed.update((current) => new Set([...current].filter((id) => id !== rule.id)))
    }
  }

  /**
   * Forgets one (holder, account) pair: that holder's next transfers no
   * longer count the account. A merchant rule naming it stays.
   */
  async forget(pair: LinkedHolderAccount): Promise<boolean> {
    this.forgotten.update((current) => new Set([...current, pair.id]))
    try {
      await this.api.forgetLinkedHolder(pair.id)
      this.holderList.value.update((holders) =>
        (holders ?? []).map((holder) => ({
          ...holder,
          accounts: holder.accounts.filter((item) => item.id !== pair.id),
        }))
      )
      /** t(rules.holders.toast.forgotten) */
      this.toasts.show({ messageKey: 'rules.holders.toast.forgotten' })
      return true
    } catch (error) {
      this.fail(error)
      return false
    } finally {
      this.forgotten.update((current) => new Set([...current].filter((id) => id !== pair.id)))
    }
  }

  /** Resolves with how many transactions the rule categorized, or null when it failed. */
  async apply(rule: MerchantRule): Promise<number | null> {
    if (this.applying() !== null) {
      return null
    }
    this.applying.set(rule.id)
    try {
      const updated = await this.api.apply(rule.id)
      if (updated > 0) {
        // Categories moved in months this screen cannot know: none is trusted any more.
        this.months.invalidateAll()
      }
      /** t(rules.toast.applied) */
      this.toasts.show({
        messageKey: 'rules.toast.applied',
        params: { count: updated },
        status: 'good',
      })
      this.list.reload()
      return updated
    } catch (error) {
      this.fail(error)
      return null
    } finally {
      this.applying.set(null)
    }
  }

  /** Applying only categorizes, so a transfer rule just says it was saved. */
  private offerApply(rule: MerchantRule): void {
    if (rule.categoryId === null) {
      /** t(rules.toast.saved) */
      this.toasts.show({ messageKey: 'rules.toast.saved', status: 'good' })
      return
    }
    /** t(rules.toast.savedApply, rules.toast.apply) */
    this.toasts.show({
      messageKey: 'rules.toast.savedApply',
      status: 'good',
      action: { labelKey: 'rules.toast.apply', run: () => void this.apply(rule) },
    })
  }

  private fail(error: unknown): void {
    const apiError = toApiError(error)
    if (apiError.kind === 'unauthorized') {
      return
    }
    const message = failureMessage(apiError)
    this.toasts.show({ messageKey: message.key, params: message.params, status: 'critical' })
  }
}
