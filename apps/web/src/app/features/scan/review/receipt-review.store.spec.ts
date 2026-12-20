import { TestBed } from '@angular/core/testing'
import type { Mock } from 'vitest'
import { AccountsApi } from '../../../core/household/accounts.api'
import { WINDOW } from '../../../core/platform/window.token'
import { ToastStore } from '../../../core/ui/toast.store'
import { todayIn } from '../../../domain/month'
import {
  aReceipt,
  outboxMock,
  receiptsApiMock,
  scanTestingProviders,
  type OutboxMock,
  type ReceiptsApiMock,
} from '../../../../testing/scan-testing'
import { aTransaction } from '../../../../testing/ledger-fixtures'
import { httpError, networkError, validationError } from '../../../../testing/session-fixtures'
import { ReceiptReviewStore } from './receipt-review.store'

describe('ReceiptReviewStore', () => {
  let api: ReceiptsApiMock
  let outbox: OutboxMock
  let months: { invalidate: Mock }
  let toasts: { show: ReturnType<typeof vi.fn> }
  let storage: Map<string, string>
  let vibrate: ReturnType<typeof vi.fn>
  let view: {
    navigator: { onLine: boolean; vibrate: ReturnType<typeof vi.fn> }
    localStorage: unknown
  }

  function setup(stored: Record<string, string> = {}) {
    api = receiptsApiMock()
    outbox = outboxMock()
    months = { invalidate: vi.fn() }
    toasts = { show: vi.fn(() => 1) }
    storage = new Map(Object.entries(stored))
    vibrate = vi.fn()
    view = {
      navigator: { onLine: true, vibrate },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    }
    TestBed.configureTestingModule({
      providers: [
        ReceiptReviewStore,
        ...scanTestingProviders({ api, months, outbox }),
        { provide: ToastStore, useValue: toasts },
        { provide: WINDOW, useValue: view },
      ],
    })
    return TestBed.inject(ReceiptReviewStore)
  }

  it('test_the_draft_opens_as_an_expense_with_the_receipt_values_paid_by_you', async () => {
    const store = setup()

    await store.start(aReceipt())

    expect(store.entry()).toEqual({
      kind: 'expense',
      amountCents: 2345,
      accountId: 1,
      paidByUserId: 1,
      categoryId: 20,
      date: '2026-09-14',
      payee: 'Corner Grocer',
      description: '',
      isPrivate: false,
      tags: [],
    })
    expect(store.splitByLines()).toBe(false)
  })

  it('test_the_account_is_the_one_you_last_used_on_this_device', async () => {
    const store = setup({ 'qa:account:1': '2' })

    await store.start(aReceipt())

    expect(store.entry().accountId).toBe(2)
  })

  it('test_missing_fields_fall_back_to_today_no_payee_and_no_category', async () => {
    const store = setup()

    await store.start(
      aReceipt({ merchant: null, date: null, categoryId: null, categorySlug: null })
    )

    expect(store.entry().payee).toBe('')
    expect(store.entry().date).toBe(todayIn('Australia/Brisbane'))
    expect(store.entry().categoryId).toBeNull()
  })

  it('test_a_suggested_category_the_household_does_not_offer_is_dropped', async () => {
    const store = setup()

    await store.start(aReceipt({ categoryId: 30, categorySlug: 'salary' }))

    expect(store.entry().categoryId).toBeNull()
  })

  it('test_the_confidence_hint_follows_the_model_confidence', async () => {
    const store = setup()

    await store.start(aReceipt({ confidence: 0.4 }))

    expect(store.confidence()).toBe('low')
  })

  it('test_splitting_by_lines_needs_two_lines_and_gives_each_the_receipt_category', async () => {
    const store = setup()
    await store.start(aReceipt({ items: [{ description: 'One', amountCents: 2345, quantity: 1 }] }))
    expect(store.canSplit()).toBe(false)
    store.toggleSplit(true)
    expect(store.splitByLines()).toBe(false)

    await store.start(aReceipt())
    store.toggleSplit(true)
    expect(store.splitByLines()).toBe(true)
    expect(store.lines().map((line) => line.categoryId)).toEqual([20, 20, 20])
  })

  it('test_lines_without_a_category_take_the_one_picked_on_the_form', async () => {
    const store = setup()
    await store.start(aReceipt({ categoryId: null, categorySlug: null }))
    store.entry.update((entry) => ({ ...entry, categoryId: 11 }))

    store.toggleSplit(true)

    expect(store.lines().map((line) => line.categoryId)).toEqual([11, 11, 11])
  })

  it('test_selected_lines_can_be_merged_dropped_or_given_a_category', async () => {
    const store = setup()
    await store.start(aReceipt())
    store.toggleSplit(true)

    store.selection.set(new Set([1, 3]))
    store.mergeSelected()
    expect(store.lines().map((line) => [line.description, line.amountCents])).toEqual([
      ['Bananas 1kg + Sourdough loaf', 690],
      ['Coffee beans 500g', 1655],
    ])
    expect(store.selection().size).toBe(0)

    store.selection.set(new Set([2]))
    store.categorizeSelected(11)
    expect(store.lines()[1]?.categoryId).toBe(11)

    store.dropLine(1)
    expect(store.lines().map((line) => line.id)).toEqual([2])
    expect(store.issues()).toContain('tooFewLines')
  })

  it('test_the_last_line_absorbs_the_difference_and_the_hint_says_how_much', async () => {
    const store = setup()
    await store.start(aReceipt({ totalCents: 2340 }))
    store.toggleSplit(true)

    expect(store.settled().map((line) => line.amountCents)).toEqual([390, 1655, 295])
    expect(store.differenceCents()).toBe(-5)
    expect(store.canSave()).toBe(true)
  })

  it('test_saving_posts_a_receipt_expense_with_a_client_id', async () => {
    const store = setup()
    await store.start(aReceipt())

    await expect(store.save()).resolves.toBe(true)

    expect(api.save).toHaveBeenCalledWith({
      clientId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      kind: 'expense',
      accountId: 1,
      date: '2026-09-14',
      amountCents: 2345,
      categoryId: 20,
      payee: 'Corner Grocer',
      description: null,
      paidByUserId: 1,
      isPrivate: false,
      tags: [],
      source: 'receipt',
    })
  })

  it('test_saving_split_by_lines_sends_one_split_per_line_and_no_single_category', async () => {
    const store = setup()
    await store.start(aReceipt())
    store.toggleSplit(true)
    store.selection.set(new Set([2]))
    store.categorizeSelected(11)

    await store.save()

    const body = api.save.mock.calls[0]?.[0] as Record<string, unknown>
    expect(body).not.toHaveProperty('categoryId')
    expect(body['splits']).toEqual([
      { categoryId: 20, amountCents: 390, memo: 'Bananas 1kg' },
      { categoryId: 11, amountCents: 1655, memo: 'Coffee beans 500g' },
      { categoryId: 20, amountCents: 300, memo: 'Sourdough loaf' },
    ])
  })

  it('test_after_saving_the_month_reloads_the_account_is_remembered_and_a_toast_confirms', async () => {
    const store = setup()
    await store.start(aReceipt())

    await store.save()

    expect(months.invalidate).toHaveBeenCalledWith('2026-09')
    expect(storage.get('qa:account:1')).toBe('1')
    expect(vibrate).toHaveBeenCalledWith(10)
    expect(toasts.show).toHaveBeenCalledWith({ messageKey: 'scan.toast.saved' })
  })

  it('test_a_422_goes_under_the_fields_and_keeps_the_draft', async () => {
    const store = setup()
    await store.start(aReceipt())
    api.save.mockRejectedValueOnce(validationError({ date: 'The date is too far back' }))

    await expect(store.save()).resolves.toBe(false)

    expect(store.fieldErrors()).toEqual({ date: 'The date is too far back' })
    expect(store.entry().payee).toBe('Corner Grocer')
  })

  /** The toast's action, as the person taps it. */
  function toastAction(): { labelKey: string; run: () => void } {
    const toast = toasts.show.mock.calls.at(-1)?.[0] as {
      action?: { labelKey: string; run: () => void }
    }
    if (!toast.action) {
      throw new Error('the last toast has no action')
    }
    return toast.action
  }

  it('test_a_save_that_finds_no_connection_queues_the_receipt_with_the_same_client_id', async () => {
    const store = setup()
    await store.start(aReceipt())
    api.save.mockRejectedValueOnce(networkError())

    await expect(store.save()).resolves.toBe(true)

    const sent = api.save.mock.calls[0]?.[0] as Record<string, unknown>
    expect(outbox.enqueue).toHaveBeenCalledExactlyOnceWith({
      kind: 'transaction',
      payload: { ...sent, categoryId: 20, source: 'receipt' },
    })
    expect(toasts.show).toHaveBeenCalledWith({
      messageKey: 'scan.toast.queued',
      action: { labelKey: 'scan.toast.undo', run: expect.any(Function) },
    })
    expect(storage.get('qa:account:1')).toBe('1')
    expect(vibrate).toHaveBeenCalledWith(10)
    // Not on the server yet: the outbox refreshes the month once it syncs.
    expect(months.invalidate).not.toHaveBeenCalled()
  })

  it('test_offline_a_split_receipt_is_queued_with_its_lines_without_trying_the_network', async () => {
    const store = setup()
    await store.start(aReceipt())
    store.toggleSplit(true)
    view.navigator.onLine = false

    await expect(store.save()).resolves.toBe(true)

    expect(api.save).not.toHaveBeenCalled()
    expect(outbox.enqueue).toHaveBeenCalledExactlyOnceWith({
      kind: 'transaction',
      payload: expect.objectContaining({
        categoryId: null,
        source: 'receipt',
        amountCents: 2345,
        splits: [
          { categoryId: 20, amountCents: 390, memo: 'Bananas 1kg' },
          { categoryId: 20, amountCents: 1655, memo: 'Coffee beans 500g' },
          { categoryId: 20, amountCents: 300, memo: 'Sourdough loaf' },
        ],
      }),
    })
  })

  it('test_a_server_error_or_a_throttle_queues_it_too_since_it_may_have_landed', async () => {
    const store = setup()
    await store.start(aReceipt())
    api.save.mockRejectedValueOnce(httpError(503)).mockRejectedValueOnce(httpError(429))

    await expect(store.save()).resolves.toBe(true)
    await expect(store.save()).resolves.toBe(true)

    expect(outbox.enqueue).toHaveBeenCalledTimes(2)
  })

  it('test_a_device_that_cannot_store_the_queue_says_to_keep_the_app_open', async () => {
    const store = setup()
    await store.start(aReceipt())
    outbox.isPersisted.set(false)
    view.navigator.onLine = false

    await store.save()

    expect(toasts.show).toHaveBeenCalledWith(
      expect.objectContaining({ messageKey: 'scan.toast.queuedMemory' })
    )
  })

  it('test_undo_on_the_saved_offline_toast_drops_the_queued_receipt', async () => {
    const store = setup()
    await store.start(aReceipt())
    view.navigator.onLine = false
    await store.save()
    const { payload } = outbox.enqueue.mock.calls[0]?.[0] as { payload: { clientId: string } }

    toastAction().run()

    await vi.waitFor(() =>
      expect(toasts.show).toHaveBeenLastCalledWith({ messageKey: 'scan.toast.undone' })
    )
    expect(outbox.undo).toHaveBeenCalledWith(payload.clientId)
  })

  it('test_undo_after_the_receipt_synced_elsewhere_says_where_to_delete_it', async () => {
    const store = setup()
    await store.start(aReceipt())
    view.navigator.onLine = false
    await store.save()
    outbox.undo.mockResolvedValueOnce('missing')

    toastAction().run()

    await vi.waitFor(() =>
      expect(toasts.show).toHaveBeenLastCalledWith({ messageKey: 'scan.toast.undoSynced' })
    )
  })

  it('test_nothing_is_sent_while_the_draft_cannot_be_saved', async () => {
    const store = setup()
    await store.start(aReceipt({ totalCents: null, items: [] }))

    expect(store.canSave()).toBe(false)
    await expect(store.save()).resolves.toBe(false)
    expect(api.save).not.toHaveBeenCalled()
  })

  describe('currency', () => {
    it('test_a_receipt_in_another_currency_waits_until_the_person_continues', async () => {
      const store = setup()
      await store.start(aReceipt({ currencyCode: 'USD' }))

      expect(store.foreignCurrency()).toBe('USD')
      expect(store.householdCurrency()).toBe('AUD')
      expect(store.currencyPending()).toBe(true)
      expect(store.canSave()).toBe(false)

      store.continueInHouseholdCurrency()

      expect(store.currencyPending()).toBe(false)
      expect(store.canSave()).toBe(true)
    })

    it('test_continuing_saves_the_amounts_as_typed_without_converting', async () => {
      const store = setup()
      await store.start(aReceipt({ currencyCode: 'USD', totalCents: 1999 }))
      store.continueInHouseholdCurrency()

      await store.save()

      expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 1999 }))
    })

    it('test_a_receipt_in_the_households_currency_or_without_one_saves_directly', async () => {
      const store = setup()
      await store.start(aReceipt({ currencyCode: 'AUD' }))
      expect(store.foreignCurrency()).toBeNull()
      expect(store.canSave()).toBe(true)

      await store.start(aReceipt({ currencyCode: null }))
      expect(store.currencyPending()).toBe(false)
      expect(store.canSave()).toBe(true)
    })

    it('test_each_new_receipt_asks_again', async () => {
      const store = setup()
      await store.start(aReceipt({ currencyCode: 'USD' }))
      store.continueInHouseholdCurrency()

      await store.start(aReceipt({ currencyCode: 'EUR' }))

      expect(store.foreignCurrency()).toBe('EUR')
      expect(store.currencyPending()).toBe(true)
    })
  })

  describe('onto a transaction already in the ledger', () => {
    /** The bank's row of the same purchase: one line, its own category, no payee. */
    const bankRow = (overrides: Parameters<typeof aTransaction>[0] = {}) =>
      aTransaction({
        id: 77,
        date: '2026-09-15',
        amountCents: -2345,
        source: 'import',
        status: 'cleared',
        categoryId: 11,
        payee: null,
        rawDescription: 'V0001 SUPERMARKET 123456',
        ...overrides,
      })

    it('test_receipt_lines_become_the_splits_of_an_imported_transaction', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow())

      expect(store.canSave()).toBe(true)
      await expect(store.save('Other on this receipt')).resolves.toBe(true)

      expect(api.apply).toHaveBeenCalledWith(77, {
        payee: 'Corner Grocer',
        splits: [
          { categoryId: 20, amountCents: 390, memo: 'Bananas 1kg' },
          { categoryId: 20, amountCents: 1655, memo: 'Coffee beans 500g' },
          { categoryId: 20, amountCents: 300, memo: 'Sourdough loaf' },
        ],
      })
      // Never a second transaction, never the row's money fields.
      expect(api.save).not.toHaveBeenCalled()
      expect(outbox.enqueue).not.toHaveBeenCalled()
      const body = api.apply.mock.calls[0]?.[1] as Record<string, unknown>
      for (const field of ['amountCents', 'accountId', 'date', 'status', 'paidByUserId']) {
        expect(body).not.toHaveProperty(field)
      }
      expect(months.invalidate).toHaveBeenCalledWith('2026-10')
      expect(toasts.show).toHaveBeenCalledWith({ messageKey: 'scan.toast.applied' })
    })

    it('test_the_difference_to_the_bank_amount_goes_on_an_other_line_after_a_warning', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow({ amountCents: -2500 }))

      expect(store.totalPending()).toBe(true)
      expect(store.canSave()).toBe(false)
      store.continueWithOtherTotal()

      expect(store.otherCents()).toBe(155)
      expect(store.otherCategoryId()).toBe(11)
      expect(store.canSave()).toBe(true)
      await store.save('Other on this receipt')

      const body = api.apply.mock.calls[0]?.[1] as { splits: unknown[] }
      expect(body.splits).toHaveLength(4)
      expect(body.splits.at(-1)).toEqual({
        categoryId: 11,
        amountCents: 155,
        memo: 'Other on this receipt',
      })
    })

    it('test_the_other_line_takes_its_own_category', async () => {
      const store = setup()
      await store.start(aReceipt({ totalCents: null }), bankRow({ amountCents: -2500 }))

      expect(store.totalPending()).toBe(false)
      store.setLineCategory(0, 10)

      expect(store.otherCategoryId()).toBe(10)
    })

    it('test_a_payee_the_row_already_has_is_kept', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow({ payee: 'Supermarket' }))

      await store.save()

      expect(api.apply.mock.calls[0]?.[1]).not.toHaveProperty('payee')
    })

    it('test_a_one_line_receipt_on_a_flagged_pending_hold_keeps_the_warning', async () => {
      const oneLine = aReceipt({
        items: [{ description: 'Groceries', amountCents: 2345, quantity: 1 }],
      })
      const store = setup()
      await store.start(oneLine, bankRow({ status: 'pending', needsReview: true, payee: 'Grocer' }))

      await expect(store.save('Other on this receipt')).resolves.toBe(true)
      expect(api.apply).toHaveBeenLastCalledWith(77, { categoryId: 20, needsReview: true })

      // A posted row keeps the API's rule: categorizing is reviewing.
      await store.start(oneLine, bankRow({ needsReview: true, payee: 'Grocer' }))
      await store.save('Other on this receipt')
      expect(api.apply).toHaveBeenLastCalledWith(77, { categoryId: 20 })
    })

    it('test_retry_after_a_failed_load_still_applies_to_the_row', async () => {
      const store = setup()
      const accounts = TestBed.inject(AccountsApi)
      vi.mocked(accounts.list).mockRejectedValueOnce(httpError(503))
      await store.start(aReceipt(), bankRow())
      expect(store.loadState()).toBe('error')

      await store.retry()

      expect(store.loadState()).toBe('ready')
      expect(store.target()?.id).toBe(77)
      await store.save('Other on this receipt')
      expect(api.apply).toHaveBeenCalledWith(77, expect.anything())
      expect(api.save).not.toHaveBeenCalled()
    })

    it('test_lines_over_the_bank_amount_block_the_save', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow({ amountCents: -2000 }))
      store.continueWithOtherTotal()

      expect(store.issues()).toEqual(['overTotal'])
      expect(store.canSave()).toBe(false)
      await expect(store.save()).resolves.toBe(false)
      expect(api.apply).not.toHaveBeenCalled()
    })

    it('test_the_api_refusals_are_said_and_nothing_is_created', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow())
      const refusals: [unknown, string][] = [
        [httpError(409, { code: 'E_TRANSFER_LEG' }), 'scan.onto.refused.transfer'],
        [httpError(409, { code: 'E_PAYSLIP_LINE' }), 'scan.onto.refused.payslip'],
        [httpError(403, { code: 'E_TRANSACTION_PRIVATE' }), 'scan.onto.refused.private'],
        [httpError(404, { code: 'E_ROW_NOT_FOUND' }), 'scan.onto.refused.notFound'],
        [validationError({ splits: 'The lines do not add up' }), 'scan.onto.refused.invalid'],
      ]

      for (const [error, messageKey] of refusals) {
        api.apply.mockRejectedValueOnce(error)
        await expect(store.save()).resolves.toBe(false)
        expect(toasts.show).toHaveBeenLastCalledWith({ messageKey, status: 'critical' })
      }
      expect(api.save).not.toHaveBeenCalled()
      expect(outbox.enqueue).not.toHaveBeenCalled()
    })

    it('test_a_row_split_meanwhile_is_said_reloaded_and_never_overwritten', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow())
      api.apply.mockRejectedValueOnce(httpError(409, { code: 'E_ALREADY_SPLIT' }))
      api.transaction.mockResolvedValueOnce(bankRow({ isSplit: true, categoryId: null }))

      await expect(store.save()).resolves.toBe(false)

      expect(toasts.show).toHaveBeenLastCalledWith({
        messageKey: 'scan.onto.refused.split',
        status: 'critical',
      })
      expect(api.transaction).toHaveBeenCalledWith(77)
      expect(store.target()?.isSplit).toBe(true)
      expect(store.targetProblem()).toBe('split')
      expect(store.canSave()).toBe(false)
      await expect(store.save()).resolves.toBe(false)
      expect(api.apply).toHaveBeenCalledTimes(1)
    })

    it('test_a_receipt_in_another_currency_than_the_row_is_never_applied', async () => {
      const store = setup()
      await store.start(aReceipt({ currencyCode: 'USD' }), bankRow())

      expect(store.ontoCurrency()).toEqual({ receipt: 'USD', row: 'AUD' })
      // No "continue as typed" here: the person categorises the row by hand.
      expect(store.currencyPending()).toBe(false)
      expect(store.canSave()).toBe(false)
      await expect(store.save()).resolves.toBe(false)
      expect(api.apply).not.toHaveBeenCalled()
    })

    it('test_a_receipt_in_the_rows_own_currency_applies_without_a_warning', async () => {
      const store = setup()
      await store.start(aReceipt({ currencyCode: 'USD' }), bankRow({ currencyCode: 'USD' }))

      expect(store.ontoCurrency()).toBeNull()
      expect(store.currencyPending()).toBe(false)
      expect(store.canSave()).toBe(true)
    })

    it('test_offline_the_breakdown_is_not_queued', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow())
      view.navigator.onLine = false

      await expect(store.save()).resolves.toBe(false)

      expect(api.apply).not.toHaveBeenCalled()
      expect(outbox.enqueue).not.toHaveBeenCalled()
      expect(toasts.show).toHaveBeenCalledWith({
        messageKey: 'scan.onto.refused.offline',
        status: 'critical',
      })
    })

    it('test_a_lost_connection_while_applying_is_not_queued_either', async () => {
      const store = setup()
      await store.start(aReceipt(), bankRow())
      api.apply.mockRejectedValueOnce(networkError())

      await expect(store.save()).resolves.toBe(false)

      expect(outbox.enqueue).not.toHaveBeenCalled()
      expect(toasts.show).toHaveBeenCalledWith({ messageKey: 'errors.offline', status: 'critical' })
    })
  })
})
