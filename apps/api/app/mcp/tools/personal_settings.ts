import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { LOCALES, THEMES, type NotificationSettings } from '@monkimoney/shared'
import type User from '#models/user'
import { defineTool } from '#mcp/tool'
import { validated } from '#mcp/schemas'
import { updateProfileValidator } from '#validators/auth'
import ProfileService from '#services/auth/profile_service'
import UserTransformer from '#transformers/user_transformer'
import { updateNotificationSettingsValidator } from '#validators/push'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { changedEntity, entityWriteOutput } from '#mcp/entity_write'
import NotificationSettingsService from '#services/push/notification_settings_service'

/**
 * The caller's own settings (Settings > Profile and Notifications), never
 * a partner's: `PATCH /me` with only its name, language and theme (the
 * payload is built here from those three, so a password, the current
 * password or an email can never reach `ProfileService`), and
 * `PATCH /me/notifications`. Both answer the person's own id, never the email.
 */

const profileSchema = z.object({
  id: z.number().describe("The person's user id"),
  fullName: z.string(),
  locale: z.enum(LOCALES).describe("The app's language for this person"),
  theme: z.enum(THEMES),
})

type ProfileProjection = z.input<typeof profileSchema>

function profileOf(user: User): ProfileProjection {
  const seen = new UserTransformer(user).toObject()
  return {
    id: seen.id,
    fullName: seen.fullName,
    locale: seen.locale as ProfileProjection['locale'],
    theme: seen.theme as ProfileProjection['theme'],
  }
}

const UPDATE_PROFILE = 'update_profile'

export const updateProfile = defineTool({
  name: UPDATE_PROFILE,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update my profile',
  description:
    "Changes the caller's own name, app language (`en`, `es`) or theme (`light`, `dark`, `system`); fields left out stay. It never changes a password, an email or anyone else's profile.",
  input: z.object({
    fullName: z.string().min(1).max(120).optional(),
    locale: z.enum(LOCALES).optional(),
    theme: z.enum(THEMES).optional(),
  }),
  output: entityWriteOutput(profileSchema),
  async run(args, ctx) {
    const { user } = ctx.principal
    // Only these three keys: nothing else the endpoint takes can get through.
    const payload = await validated(updateProfileValidator, {
      fullName: args.fullName,
      locale: args.locale,
      theme: args.theme,
    })
    const before = profileOf(user)
    const changes = Object.entries(payload).filter(
      ([key, value]) => value !== undefined && value !== before[key as keyof ProfileProjection]
    )
    const service = await app.container.make(ProfileService)

    await service.update(
      user,
      { fullName: payload.fullName, locale: payload.locale, theme: payload.theme },
      changes.length === 0
        ? {}
        : {
            written: (trx) =>
              AssistantWriteLog.recordTargets(trx, {
                principal: ctx.principal,
                tool: UPDATE_PROFILE,
                action: 'updated',
                targetType: 'user',
                targetIds: [user.id],
              }),
          }
    )
    if (changes.length === 0) {
      return {
        changed: [],
        skipped: [{ id: user.id, reason: 'unchanged' }],
        message: 'The profile already had these values: nothing changed.',
      }
    }
    return {
      changed: [changedEntity(before, profileOf(user))],
      skipped: [],
      message: 'Profile updated.',
    }
  },
})

const settingsSchema = z.object({
  id: z.number().describe("The person's user id"),
  summaryReady: z.boolean().describe('Push when a monthly summary is ready'),
  goalReached: z.boolean().describe('Push when a goal is reached'),
  dailyReminder: z.boolean().describe('A daily push to log spending'),
  reminderTime: z.string().describe("'HH:mm', 00:00 to 23:30"),
  reminderWeekdays: z.array(z.number().int()).describe('ISO weekdays, Monday 1 to Sunday 7'),
})

type SettingsProjection = z.input<typeof settingsSchema>

function settingsOf(userId: number, settings: NotificationSettings): SettingsProjection {
  return {
    id: userId,
    summaryReady: settings.summaryReady,
    goalReached: settings.goalReached,
    dailyReminder: settings.dailyReminder,
    reminderTime: settings.reminderTime,
    reminderWeekdays: [...settings.reminderWeekdays],
  }
}

const UPDATE_NOTIFICATIONS = 'update_notification_settings'

export const updateNotificationSettings = defineTool({
  name: UPDATE_NOTIFICATIONS,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update my notifications',
  description:
    "Changes the caller's own push notification preferences; fields left out stay. reminderTime is 'HH:mm' from 00:00 to 23:30; reminderWeekdays are one to seven distinct ISO weekdays (Monday 1).",
  input: z.object({
    summaryReady: z.boolean().optional(),
    goalReached: z.boolean().optional(),
    dailyReminder: z.boolean().optional(),
    reminderTime: z.string().max(5).optional(),
    reminderWeekdays: z.array(z.number().int()).max(7).optional(),
  }),
  output: entityWriteOutput(settingsSchema),
  async run(args, ctx) {
    const { user } = ctx.principal
    const changes = await validated(updateNotificationSettingsValidator, {
      summaryReady: args.summaryReady,
      goalReached: args.goalReached,
      dailyReminder: args.dailyReminder,
      reminderTime: args.reminderTime,
      reminderWeekdays: args.reminderWeekdays,
    })
    const service = await app.container.make(NotificationSettingsService)
    const before = settingsOf(user.id, await service.of(user))

    let traced = false
    const saved = await service.update(user, changes, {
      async written(trx) {
        const after = settingsOf(user.id, await service.of(user, trx))
        if (JSON.stringify(after) === JSON.stringify(before)) return
        traced = true
        await AssistantWriteLog.recordTargets(trx, {
          principal: ctx.principal,
          tool: UPDATE_NOTIFICATIONS,
          action: 'updated',
          targetType: 'notification_settings',
          targetIds: [user.id],
        })
      },
    })
    const after = settingsOf(user.id, saved)
    if (!traced) {
      return {
        changed: [],
        skipped: [{ id: user.id, reason: 'unchanged' }],
        message: 'The notifications already had these values: nothing changed.',
      }
    }
    return {
      changed: [changedEntity(before, after)],
      skipped: [],
      message: 'Notification settings updated.',
    }
  },
})
