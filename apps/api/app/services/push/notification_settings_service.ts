import type User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import UserNotificationSetting from '#models/user_notification_setting'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  sortedWeekdays,
  type NotificationSettings,
} from '@monkimoney/shared'

/** Optional hook for a caller that records the change (the MCP trace); the web never passes it. */
export interface NotificationSettingsWriteOptions {
  /** After the upsert, inside the same DB transaction. */
  written?: (trx: TransactionClientContract) => Promise<void>
}

/** A person's preferences: their row, or the defaults while they never saved one. */
export default class NotificationSettingsService {
  /** `client`: read inside a caller's transaction (its own uncommitted write included). */
  async of(user: User, client?: TransactionClientContract): Promise<NotificationSettings> {
    const row = await UserNotificationSetting.findBy('user_id', user.id, { client })
    return row ? settingsOf(row) : defaults()
  }

  /** Saves the given fields (the rest keep their value or default) in one upsert. */
  async update(
    user: User,
    changes: Partial<NotificationSettings>,
    options: NotificationSettingsWriteOptions = {}
  ): Promise<NotificationSettings> {
    const now = new Date()
    const columns = {
      ...(changes.summaryReady === undefined ? {} : { summary_ready: changes.summaryReady }),
      ...(changes.goalReached === undefined ? {} : { goal_reached: changes.goalReached }),
      ...(changes.dailyReminder === undefined ? {} : { daily_reminder: changes.dailyReminder }),
      ...(changes.reminderTime === undefined ? {} : { reminder_time: changes.reminderTime }),
      ...(changes.reminderWeekdays === undefined
        ? {}
        : { reminder_weekdays: JSON.stringify(sortedWeekdays(changes.reminderWeekdays)) }),
    }
    await db.transaction(async (trx) => {
      await this.upsert(trx, user, columns, now)
      await options.written?.(trx)
    })
    return this.of(user)
  }

  protected async upsert(
    trx: TransactionClientContract,
    user: User,
    columns: Record<string, unknown>,
    now: Date
  ) {
    const insert = trx
      .knexQuery()
      .table(UserNotificationSetting.table)
      .insert({
        user_id: user.id,
        summary_ready: DEFAULT_NOTIFICATION_SETTINGS.summaryReady,
        goal_reached: DEFAULT_NOTIFICATION_SETTINGS.goalReached,
        daily_reminder: DEFAULT_NOTIFICATION_SETTINGS.dailyReminder,
        reminder_time: DEFAULT_NOTIFICATION_SETTINGS.reminderTime,
        reminder_weekdays: JSON.stringify(DEFAULT_NOTIFICATION_SETTINGS.reminderWeekdays),
        ...columns,
        created_at: now,
        updated_at: now,
      })
      .onConflict('user_id')
    await (Object.keys(columns).length > 0
      ? insert.merge([...Object.keys(columns), 'updated_at'])
      : insert.ignore())
  }
}

export function settingsOf(row: UserNotificationSetting): NotificationSettings {
  return {
    summaryReady: row.summaryReady,
    goalReached: row.goalReached,
    dailyReminder: row.dailyReminder,
    reminderTime: row.reminderTime,
    reminderWeekdays: sortedWeekdays(row.reminderWeekdays),
  }
}

/** A fresh copy: the shared defaults are never handed out (their array would be shared). */
function defaults(): NotificationSettings {
  return {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    reminderWeekdays: [...DEFAULT_NOTIFICATION_SETTINGS.reminderWeekdays],
  }
}
