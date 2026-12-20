# Voice pass: changed strings

The voice pass was by exception: a string changed only when it broke the
voice in `docs/design/DESIGN.md` (direct, dry, brief, kind; the fact first,
then the next step; no exclamation marks, no emoji, never first person,
buttons say what happens) or when DESIGN.md already gives a sample for it.

Reviewed: the push texts (`apps/api/resources/lang/*/messages.json`) and, in
the web, the Month empty state, install card and committed card; the goals
empty states and the at-target note; Settings → Notifications; onboarding;
the auth headings; the import result. Everything else in those scopes
already followed the voice and is unchanged.

`apps/web/src/app/core/i18n/i18n.voice.spec.ts` now checks the reviewed
parts for exclamation marks, emoji and first-person words in both languages.

| Catalogue                    | Key                        | Lang | Before                                                                                                                                             | After                                                                                                                                                    | Why                                              |
| ---------------------------- | -------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| api `messages.json`          | `push.goalReached.title`   | en   | You reached {goal}                                                                                                                                 | Goal met: {goal}                                                                                                                                         | DESIGN.md sample                                 |
| api `messages.json`          | `push.goalReached.title`   | es   | Llegaste a tu meta: {goal}                                                                                                                         | Meta cumplida: {goal}                                                                                                                                    | DESIGN.md sample                                 |
| api `messages.json`          | `push.dailyReminder.title` | en   | Did you log anything today?                                                                                                                        | Logged today?                                                                                                                                            | DESIGN.md sample                                 |
| api `messages.json`          | `push.dailyReminder.title` | es   | ¿Registraste algo hoy?                                                                                                                             | ¿Anotaste lo de hoy?                                                                                                                                     | DESIGN.md sample                                 |
| web `month`                  | `empty.title`              | en   | Nothing in {month} yet.                                                                                                                            | (unchanged)                                                                                                                                              | already the DESIGN.md sample                     |
| web `month`                  | `empty.title`              | es   | Aún no hay nada en {month}.                                                                                                                        | Nada en {month} todavía.                                                                                                                                 | DESIGN.md sample                                 |
| web `month`                  | `committed.found`          | en   | Found # recurring payment(s)                                                                                                                       | (unchanged)                                                                                                                                              | no subject, already fine                         |
| web `month`                  | `committed.found`          | es   | Encontramos # pago(s) recurrente(s)                                                                                                                | # pago(s) recurrente(s) encontrado(s)                                                                                                                    | first person; same as en now                     |
| web `goals`                  | `detail.atTarget.title`    | en   | You reached your target                                                                                                                            | Goal met                                                                                                                                                 | DESIGN.md wording, matches the push and the card |
| web `goals`                  | `detail.atTarget.title`    | es   | Llegaste a tu meta                                                                                                                                 | Meta cumplida                                                                                                                                            | same                                             |
| web `settings/notifications` | `intro`                    | en   | Get a heads-up when your monthly summary is ready or a goal is reached and, if you like, an evening nudge on days you logged nothing.              | (unchanged)                                                                                                                                              | already fine                                     |
| web `settings/notifications` | `intro`                    | es   | Te avisamos cuando tu resumen del mes esté listo o alcancen una meta y, si quieres, te recordamos en la noche los días en que no registraste nada. | Recibe un aviso cuando tu resumen del mes esté listo o alcancen una meta y, si quieres, un recordatorio en la noche los días en que no registraste nada. | first person; now says what en says              |
| web `onboarding`             | `create.haveInvite`        | en   | I have an invite link                                                                                                                              | Use an invitation link                                                                                                                                   | first person; a button says what happens         |
| web `onboarding`             | `create.haveInvite`        | es   | Tengo un enlace de invitación                                                                                                                      | Usar un enlace de invitación                                                                                                                             | same                                             |

Seven keys changed (twelve strings: five keys in both languages, two in
Spanish only). No ICU argument changed.

## Seen, not changed (outside the scope of this pass)

The auth bodies still speak in the first person ("We sent a link…" /
"Enviamos un enlace…", "we will send you a link" / "te enviaremos",
"Cerramos tu sesión…"). Only the auth headings were in scope; the bodies are
on the backlog.
