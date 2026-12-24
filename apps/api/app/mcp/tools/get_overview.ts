import * as z from 'zod'
import Clock from '#services/clock'
import app from '@adonisjs/core/services/app'
import { MEMBER_ROLES } from '@monkimoney/shared'
import { defineTool } from '#mcp/tool'
import { moneySchema } from '#mcp/money'
import { peopleDirectory } from '#mcp/directory'
import AccountService from '#services/accounts/account_service'
import ReportService from '#services/reports/report_service'
import { accountSchema, projectAccount } from '#mcp/account_projection'
import { lastBankDates } from '#services/accounts/last_bank_dates'
import { currentMonth, todayIn } from '#domain/calendar/month'

const output = z.object({
  household: z.object({ name: z.string(), currency: z.string(), timezone: z.string() }),
  locale: z.string().describe('Language names and texts are given in'),
  today: z.string().describe("Today in the household's time zone"),
  currentMonth: z.string(),
  people: z.array(
    z.object({
      userId: z.number(),
      name: z.string(),
      color: z.string().nullable(),
      role: z.enum(MEMBER_ROLES),
      you: z.boolean().describe('The person this conversation is with'),
    })
  ),
  accounts: z.array(accountSchema),
  totals: z.array(z.object({ currency: z.string(), cleared: moneySchema, available: moneySchema })),
  lastBankDate: z.string().nullable().describe('Latest bank posting date of any account'),
})

export const getOverview = defineTool({
  name: 'get_overview',
  access: 'read',
  title: 'Household overview',
  description:
    "Start here. The household's currency, today's date and current month in its time zone, the people in it (who you are talking to is `you`), every account with its balance and the latest bank date imported, and the total balance per currency.",
  input: z.object({}),
  output,
  async run(_args, ctx) {
    const { household } = ctx.principal
    const [accountService, reports, clock] = await Promise.all([
      app.container.make(AccountService),
      app.container.make(ReportService),
      app.container.make(Clock),
    ])
    const [{ accounts, balances }, { totals }, bankDates, people] = await Promise.all([
      accountService.list(household),
      reports.balances(household),
      lastBankDates(household),
      peopleDirectory(ctx),
    ])
    const now = clock.now()
    const dates = [...bankDates.values()].sort()

    return {
      household: {
        name: household.name,
        currency: household.currencyCode,
        timezone: household.timezone,
      },
      locale: ctx.locale,
      today: todayIn(now, household.timezone),
      currentMonth: currentMonth(now, household.timezone),
      people: people.people,
      accounts: accounts.map((account) => projectAccount(ctx, account, balances, bankDates)),
      totals: Object.entries(totals).map(([currency, total]) => ({
        currency,
        cleared: ctx.money(total.clearedBalanceCents, currency),
        available: ctx.money(total.availableBalanceCents, currency),
      })),
      lastBankDate: dates.at(-1) ?? null,
    }
  },
})
