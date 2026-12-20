import { test } from '@japa/runner'
import { createHousehold } from '#tests/helpers/household'
import UserNotificationSetting from '#models/user_notification_setting'

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7]

test.group('Notification preferences', () => {
  test('test_a_person_who_never_chose_gets_the_summary_and_no_reminder_at_20', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()

    const response = await client.get('/api/v1/me/notifications').actingAs(owner)

    response.assertStatus(200)
    response.assertBody({
      data: {
        summaryReady: true,
        goalReached: true,
        dailyReminder: false,
        reminderTime: '20:00',
        reminderWeekdays: EVERY_DAY,
      },
    })
    assert.isNull(
      await UserNotificationSetting.findBy('user_id', owner.id),
      'reading writes nothing'
    )
  })

  test('test_patch_saves_the_given_fields_and_keeps_the_rest', async ({ client, assert }) => {
    const { owner } = await createHousehold()

    const first = await client
      .patch('/api/v1/me/notifications')
      .json({ dailyReminder: true, reminderTime: '21:30' })
      .actingAs(owner)
    first.assertStatus(200)
    first.assertBody({
      data: {
        summaryReady: true,
        goalReached: true,
        dailyReminder: true,
        reminderTime: '21:30',
        reminderWeekdays: EVERY_DAY,
      },
    })

    const second = await client
      .patch('/api/v1/me/notifications')
      .json({ summaryReady: false })
      .actingAs(owner)
    second.assertBody({
      data: {
        summaryReady: false,
        goalReached: true,
        dailyReminder: true,
        reminderTime: '21:30',
        reminderWeekdays: EVERY_DAY,
      },
    })

    const shown = await client.get('/api/v1/me/notifications').actingAs(owner)
    shown.assertBody(second.body())
    assert.lengthOf(await UserNotificationSetting.query().where('user_id', owner.id), 1)
  })

  test('test_an_empty_patch_answers_the_current_preferences', async ({ client }) => {
    const { owner } = await createHousehold()

    const response = await client.patch('/api/v1/me/notifications').json({}).actingAs(owner)

    response.assertStatus(200)
    response.assertBody({
      data: {
        summaryReady: true,
        goalReached: true,
        dailyReminder: false,
        reminderTime: '20:00',
        reminderWeekdays: EVERY_DAY,
      },
    })
  })

  test('test_patch_refuses_a_malformed_time_or_a_non_boolean_switch', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()

    for (const [field, value] of [
      ['reminderTime', '24:00'],
      ['reminderTime', '23:45'],
      ['reminderTime', '7:30'],
      ['reminderTime', '19:30:00'],
      ['reminderTime', 1930],
      ['summaryReady', 'yes'],
      ['goalReached', 'no'],
      ['dailyReminder', 1],
    ] as const) {
      const response = await client
        .patch('/api/v1/me/notifications')
        .json({ [field]: value })
        .actingAs(owner)

      response.assertStatus(422)
      assert.equal(response.body().errors[0].field, field, `${field}: ${value}`)
    }
    assert.isNull(await UserNotificationSetting.findBy('user_id', owner.id))
  })

  test('test_patch_saves_the_reminder_weekdays_monday_first', async ({ client, assert }) => {
    const { owner } = await createHousehold()

    const response = await client
      .patch('/api/v1/me/notifications')
      .json({ reminderWeekdays: [7, 1, 3] })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBodyContains({ data: { reminderWeekdays: [1, 3, 7], reminderTime: '20:00' } })
    const shown = await client.get('/api/v1/me/notifications').actingAs(owner)
    shown.assertBodyContains({ data: { reminderWeekdays: [1, 3, 7] } })
    const row = await UserNotificationSetting.findByOrFail('user_id', owner.id)
    assert.deepEqual(row.reminderWeekdays, [1, 3, 7])
  })

  test('test_patch_refuses_no_weekday_a_repeated_one_or_one_out_of_range', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()

    for (const value of [
      [],
      [0],
      [8],
      [1, 1],
      ['1'],
      [1.5],
      'weekdays',
      [1, 2, 3, 4, 5, 6, 7, 1],
    ]) {
      const response = await client
        .patch('/api/v1/me/notifications')
        .json({ reminderWeekdays: value })
        .actingAs(owner)

      response.assertStatus(422)
      assert.match(response.body().errors[0].field, /^reminderWeekdays/, JSON.stringify(value))
    }
    assert.isNull(await UserNotificationSetting.findBy('user_id', owner.id))
  })

  test('test_the_reminder_time_goes_up_to_23_30_so_a_tick_still_catches_it', async ({ client }) => {
    const { owner } = await createHousehold()

    const latest = await client
      .patch('/api/v1/me/notifications')
      .json({ reminderTime: '23:30' })
      .actingAs(owner)
    latest.assertStatus(200)
    latest.assertBodyContains({ data: { reminderTime: '23:30' } })

    const tooLate = await client
      .patch('/api/v1/me/notifications')
      .json({ reminderTime: '23:31' })
      .actingAs(owner)
    tooLate.assertStatus(422)
    tooLate.assertBodyContains({
      errors: [
        {
          field: 'reminderTime',
          rule: 'reminderTime',
          message: 'The reminder time must be a time from 00:00 to 23:30',
        },
      ],
    })
  })

  test('test_the_goal_reached_push_has_its_own_switch', async ({ client, assert }) => {
    const { owner } = await createHousehold()

    const response = await client
      .patch('/api/v1/me/notifications')
      .json({ goalReached: false })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBodyContains({ data: { summaryReady: true, goalReached: false } })
    const row = await UserNotificationSetting.findByOrFail('user_id', owner.id)
    assert.isFalse(row.goalReached)
    assert.isTrue(row.summaryReady)
  })

  test('test_a_patch_without_goal_reached_keeps_the_stored_choice', async ({ client }) => {
    const { owner } = await createHousehold()
    await client
      .patch('/api/v1/me/notifications')
      .json({ goalReached: false })
      .actingAs(owner)

    // An installed app that predates the switch sends only the fields it knows.
    const response = await client
      .patch('/api/v1/me/notifications')
      .json({ summaryReady: false, dailyReminder: true })
      .actingAs(owner)

    response.assertStatus(200)
    response.assertBodyContains({
      data: { summaryReady: false, goalReached: false, dailyReminder: true },
    })
  })

  test('test_a_non_boolean_goal_reached_is_named_in_the_message', async ({ client }) => {
    const { owner } = await createHousehold()

    const response = await client
      .patch('/api/v1/me/notifications')
      .json({ goalReached: 'off' })
      .actingAs(owner)

    response.assertStatus(422)
    response.assertBodyContains({
      errors: [{ field: 'goalReached', message: 'The goal reached notification must be true or false' }],
    })
  })

  test('test_preferences_belong_to_one_person_only', async ({ client }) => {
    const { owner, member } = await createHousehold({ users: 2 })

    await client
      .patch('/api/v1/me/notifications')
      .json({ summaryReady: false, dailyReminder: true })
      .actingAs(owner)

    const partners = await client.get('/api/v1/me/notifications').actingAs(member)
    partners.assertBody({
      data: {
        summaryReady: true,
        goalReached: true,
        dailyReminder: false,
        reminderTime: '20:00',
        reminderWeekdays: EVERY_DAY,
      },
    })
  })

  test('test_preferences_need_a_signed_in_person', async ({ client }) => {
    const response = await client.get('/api/v1/me/notifications')

    response.assertStatus(401)
  })
})
