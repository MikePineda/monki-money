# Bank import pipeline

Pure code in `apps/api/app/importers` (bank CSV strategies) and
`apps/api/app/domain/importing` (no Lucid, no I/O, `today` injected). The
import service owns the database: it loads the context, calls these
functions and stores the result in `import_batches` / `import_rows`.

```
buffer --parseBankCsv--> ParsedRow[] --groupByAccountNumber--> per account:
  stageRows --> StagedRow[] --resolveRows(steps)--> ResolvedRow[]  (staging, < 1 s)
  classify job: CategorySuggesterChain + LlmSuggester on rows still under review
  confirm: user decisions --learnRules--> RuleUpsert[]
```

## Calls, in order

| Step              | Call                                                                                                                                                        | Notes                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read the upload   | `parseBankCsv(buffer): { source, rows: ParsedRow[] }` (`#importers/registry`)                                                                               | Cap the multipart read at `MAX_CSV_BYTES` (2 MB); `MAX_CSV_ROWS` = 20 000. Throws `CsvImportError` subclasses (422, `code` `E_CSV_TOO_LARGE`, `E_CSV_TOO_MANY_ROWS`, `E_CSV_ENCODING`, `E_CSV_UNKNOWN_FORMAT`, `E_CSV_MALFORMED`, `E_CSV_INVALID_VALUE`, with `line` / `column`). Add the `errors.E_CSV_*` translations.                      |
| Split by account  | `groupByAccountNumber(rows): Map<accountNumber, ParsedRow[]>`                                                                                               | One batch per account; unknown numbers -> 422 with the list to map.                                                                                                                                                                                                                                                                           |
| Stage             | `stageRows(rows, { accountId, today, payers? }): StagedRow[]`                                                                                               | File order matters (occurrence). `payers = { accountOwnerUserId, cardOwners: Map<suffix, userId>, fallbackUserId }`.                                                                                                                                                                                                                          |
| Resolve           | `resolveRows(staged, context, defaultResolverSteps(chain)): Promise<ResolvedRow[]>`                                                                         | `context = { existingHashes, candidates: CandidateTx[], transferLegs: TransferLeg[], rules: MerchantRule[], accounts: HouseholdAccount[], linkedHolders?: LinkedHolderAccount[] }`. Staging chain: `new CategorySuggesterChain([new RuleSuggester(rules), new NabCategorySuggester(mapNabCategory, categoryIdBySlug), new NoneSuggester()])`. |
| Classify (job)    | same chain with `new LlmSuggester(classify, categoryIdBySlug)` before `NoneSuggester`, over `suggestionInputFor(row)` of rows whose suggestion needs review | `classify(requests)` wraps `LlmProvider.classifyTransactions`: `ClassifyRow { id: String(index), date, amountCents, description, merchant, bankCategory: nabCategory }` and back `{ index: Number(id), slug: categorySlug, confidence, payee }`. Batches of 50; only known slugs; confidence >= 0.8 is trusted; quota errors propagate.       |
| Confirm           | `learnRules(decisions, existingRules): RuleUpsert[]`                                                                                                        | Upsert on `(household, 'merchant', merchantFullKey)`; `existingRuleId` says which rule is overwritten.                                                                                                                                                                                                                                        |
| Reconcile         | `balanceChainBreaks(rows)`, `openingBalanceCents(rows)`                                                                                                     | First import of an account: opening = oldest balance - its amount.                                                                                                                                                                                                                                                                            |
| Seed system rules | `resolveSystemRules(NAB_SYSTEM_RULES, { categoryIdBySlug, accounts })`                                                                                      | Skips targets the household lacks or has twice.                                                                                                                                                                                                                                                                                               |

Column mapping: `ResolvedRow` -> `import_rows`: `resolution` (also kept in
`proposed_resolution`, which a decision never moves), `match_transaction_id`,
`match_score`, `suggested_category_id` / `suggestion_source` /
`suggestion_confidence` (from `suggestion`), `suggested_transfer_account_id`
(`transfer.counterpartAccountId`), `suggested_paid_by_user_id` (`paidByUserId`);
`StagedRow` gives `external_hash`, `bank_date`, `date`, `amount_cents`,
`balance_cents`, `description_raw` (`detailsRaw`), `description_normalized`,
`merchant_key`, `nab_category`, `nab_merchant`, `card_suffix`, `is_pending`, `raw`.

## Row identity (hash)

`external_hash = sha256(accountNumber|bankDate|amountCents|detailsRaw|balanceCents|occurrence)`:
ISO bank date, integer cents, details as written in the file (trimmed, HTML
entities not decoded), empty string for a missing balance, and `occurrence`
= 1-based rank of the row among rows identical on the other five fields, in
file order. Identical purchases differ by running balance; zero-amount twins
(same balance) by occurrence. Re-exporting the same period gives the same
hashes, so re-importing is all `duplicate` (ignored rows included: an
`ignored` hash never comes back). Duplicates are stored too, for the review
to list them: the hash is unique per household and account among the other
rows only (partial unique index `WHERE resolution <> 'duplicate'`).

## Resolver chain

`DuplicateStep -> ZeroAmountStep -> TransferStep -> MatchStep -> SuggestCategoryStep -> TransferProofStep`

1. **Duplicate**: hash already stored for the account (by a row that is not
   itself a duplicate) -> `duplicate`. The row is stored settled
   (`confirmed_at` at staging, no suggestion) with `match_transaction_id` =
   the ledger row its first copy became, and takes no decision.
2. **Zero amount** (card checks, cancelled holds) -> `ignored`.
3. **Transfer**: the winning rule decides first (`transferAccountId` -> transfer;
   category -> not a transfer). The other account holds the opposite amount
   within +/- 2 days in the rule's account (closest wins, one row per leg;
   a leg whose bank row carries the row's own reference wins over all and
   counts up to a week away, a leg with another reference is never taken,
   and an unproven leg 3 to 7 days away is taken last so the row asks; a leg
   whose reference another row of the file carries is kept for that row, and
   those late legs are only offered once every row took the leg of its days),
   else the rule's account; on a row with the bank's transfer signal, a rule
   nobody typed (learned, or a bank default such as `Linked Acc Trns` ->
   savings) yields to an opposite leg in another account at the same bank
   when the rule's account holds none, or a weaker one (the same reference
   beats any other leg, one within 2 days beats a later one).
   Otherwise NAB `Internal transfers` or the `Linked Acc Trns` memo. The
   linked holder (`linkedHolderKey`: the key NAB's own memo gives the holder,
   `linked acc trns smith jo`, so a typed memo such as
   `ONLINE <ref> Honeymoon SMITH JO` names it too) maps to the set of accounts its
   transfers were confirmed to (`linked_holder_accounts`, plus the account of
   a `merchant` rule on that key learned by earlier releases). On NAB's own
   memo a known holder decides before the bank's generic rules. In order:
   the opposite amount within +/- 2 days in any other account (the holder's
   accounts first; both exports in one upload, or the leg already in the
   ledger, settle it); the holder's one account (`transfer_leg`, no review);
   several accounts -> `needs_confirmation` with them as
   `candidateAccountIds` (never the last one confirmed); a rule on the
   holder's key that names a category sends nothing and blocks the guess (on
   NAB's own memo the row is spending), so a person decides; else a guess: the only other active
   account at the same institution, when it is a savings/transaction account
   that is joint or has the importing account's owner (a card or loan at the
   bank, or a partner's personal account, means no guess). A guess is a
   `transfer_leg` with `needsReview` and the reason
   `transfer_destination_guessed`, never auto-confirmed; confirmed without a
   decision, both legs keep `needs_review`. Known
   account -> `transfer_leg` (no leg in the ledger: confirm creates it), unknown
   -> `needs_confirmation`. PayID to friends (`Transfers in/out`) are spending/income,
   even when the person shares a linked holder's name.
4. **Match** against `CandidateTx` (same account, same amount, date in
   `[date - 3, bankDate + 1]`, `manual|receipt|telegram`, or `import` still
   `pending`). Score: date +40 exact / +30 within 2 days / +15 within 3 (to the
   purchase or posting date, whichever is closer); payee similarity
   (token Jaro-Winkler) up to +40; a transfer leg (no payee: the other
   account's import created it) counts +40 to a row with the bank's transfer
   signal and +20 to any other, so the other account's export matches the
   leg (one day apart or two equal legs: at worst `needs_confirmation`)
   instead of adding a second transfer; same card or payer +5; only candidate +15
   (a leg offered only for being up to a week late never counts beside a
   candidate inside the window or proven by the reference).
   Tiers: >= 80 `auto_matched`; 50-79 `needs_confirmation`; < 50 unchanged;
   two candidates >= 80 -> `needs_confirmation`. A batch never claims a
   candidate twice, and assigns in two passes (`assignMatches`): first the
   candidates inside the window or proven by the reference, then, for the
   rows left without a match, the late legs nobody took (up to a week beyond
   the window), which only a person accepts. So a late leg never takes a
   match from the row it belongs to by day. Among equal transfers, a leg
   proposed for a row that turns out not to be its own goes, once the
   person turns it down, to the row that was offered none (`turnedDownLeg`,
   at confirm). Future-dated rows are never auto-matched. A transfer leg is
   never linked without a person unless the bank proves it (see "The bank
   reference and parked legs"): a row without the bank's transfer signal
   stays below 80 whatever its points.
5. **Suggest category** for rows that will become new spending/income
   (rule -> NAB map -> LLM -> none; a trusted answer stops the chain, a later
   link replaces a tentative one when trusted or more confident).
6. **Transfer proof** (`TransferProofStep`, last, so no detection signal can
   bypass it): the invariant of "First upload of an account that was never
   exported". A `transfer_leg` that creates a transfer, or pairs with a row
   already in the ledger, becomes `needs_confirmation` with
   `transfer_rule_unproven` unless the invariant lets it file alone.

`needsReview` = flag for the resulting transaction (future date, category
under review). `reasons` explains the outcome to the review screen.

## Pending -> posted

NAB rows with an empty `Processed On` are pending and change type, details and
sometimes date when they post (`EFTPOS DEBIT POS 26/09 KMART ...` ->
`MISCELLANEOUS DEBIT V1111 26/09 KMART ... <auth>`), so the hash changes.
Import them as `status = 'pending'` transactions and offer them as
`CandidateTx { source: 'import', status: 'pending' }`. When the posted row
matches one, `upgradesPendingTransaction` is true: on confirm, update that
transaction with the posted row (`status = 'cleared'`, `bank_date`,
`raw_description`, card) and mark its old import row `superseded`.

## Learning

On confirm, `create` / `transfer` rows teach a `merchant` rule (pattern =
full merchant key, `created_by = 'system'`) when the final category or
transfer account differs from the suggestion, the suggestion did not come
from a rule (LLM, NAB map, none), or the user changed the payer. Matched,
ignored, uncategorized and opted-out rows teach nothing; the last decision
for a merchant in a batch wins. A confirmed transfer row carrying NAB's
internal-transfer signal and a linked holder teaches no merchant rule: its
account joins the holder's set (`linked_holder_accounts`, one row per
holder and account with `confirmed_count`), even when a rule proposed the
account (the bank's generic `Linked Acc Trns` rule says nothing about the
holder). A memo typed in capitals (`ONLINE <ref> BALI SMITH JO`) joins the
trailing run of capitals the holder is read from, so the holders the
household knows (its set, rules on holder keys, and the holders NAB's own
memo names in the batch) end it: the longest known holder that ends the run
word by word (`SMITH JOE` is never `SMITH JO`). With none known, the whole
run is read.

The service adds two filters before `learnRules`: a guess nobody looked at
(a suggestion still under review, or a guessed transfer account, that the
person did not change) teaches nothing, and rows a person decided go last,
so their decision wins over the guesses for the same merchant. A rule on a
holder's key is never written by a confirm. `PATCH /transactions/:id` with
`applyToFuture: true` and a category learns the same kind of rule from the
bank row the transaction came from (`RuleLearner.learnFromEdit`).

## The import service (`app/services/imports`)

Endpoints and shapes: [CONTRACTS.md](CONTRACTS.md#bank-imports-and-merchant-rules).

| Piece                 | Does                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ImportStager`        | `POST /imports`: parse, map `Account Number` -> account (or `accountId`, which remembers the number), plan limit (`importsPerMonth`), one staged batch per account (409), stage + resolve every account first (one account's row may be the other leg of another's transfer), then one DB transaction for batches and rows; archive the CSV. |
| `ImportContextLoader` | `ResolverContext` from the database: stored hashes, candidates, transfer legs, rules, payers.                                                                                                                                                                                                                                                |
| `ImportDecisions`     | `PATCH /imports/:id/rows/:rowId` (one row) and `PATCH /imports/:id/rows` (several, one transaction, all or nothing): stores the person's decision in `import_rows.decision` (jsonb; absent keys keep the proposal) and validates it; confirm validates again. `reset` drops the decision first (back to `proposed_resolution`).              |
| `ImportConfirmer`     | `POST /imports/:id/confirm`: one transaction with the batch `FOR UPDATE`; `review.ts` (pure) says what each row becomes.                                                                                                                                                                                                                     |
| `ImportClassifier`    | Run by `ClassifyImportRowsJob` (`@adonisjs/queue`, inline with `QUEUE_DRIVER=sync`); releases the claim and stamps `classify_finished_at` when the run ends, failed or not.                                                                                                                                                                  |
| `ImportBookkeeping`   | Batch counts by resolution; ledger balance for the reconciliation.                                                                                                                                                                                                                                                                           |
| `ImportArchive`       | The original CSV at `imports/{householdId}/{batchId}.csv` when `DRIVE_DISK` is set (best effort).                                                                                                                                                                                                                                            |

- **Upload**: `POST /imports` is in `bodyparser.multipart.processManually`;
  the controller reads the `file` part into memory and aborts past 2 MB
  (`E_CSV_TOO_LARGE`). Nothing touches the container's disk.
- **Candidates**: the account's ledger rows in the date window that no
  posted bank row of this account claims: unlinked rows, and rows linked
  only to pending bank rows (a pending import, or a hand entry matched while
  pending), which the matcher sees as pending imports so the posted copy
  upgrades them. A transfer leg created while importing another account
  (source `import`, unlinked here) is offered as a hand entry, so the other
  account's own export later matches it instead of duplicating it.
  A leg filed under the wrong account (`ParkedLegs`: a transfer leg created
  by an import, not private, in another active account of the same bank,
  with no bank row of its own there, whose other leg has a bank row in a
  third account) is offered too, with the reason `transfer_filed_elsewhere`:
  the household had one NAB savings account when the everyday import guessed
  every internal transfer there, and S2's export now shows its own. A leg
  another savings export already matched is never offered, nor a leg of a
  payslip's transfer. The staged balance counts a claimed leg as this
  account's.
- **Transfer legs**: standalone expenses/income of the other accounts
  (never rows already in a transfer, never another member's private row)
  and the new rows of the other accounts of the same upload.
- **Stale holds**: at staging, a ledger row still pending from an earlier
  export whose bank row is missing from this one (its dates covered, no
  row of this export claiming it) is flagged `needs_review`: the bank
  dropped or changed the hold. Splitting the hold (a receipt or the split
  editor) keeps that flag: it does not answer whether the hold is still
  there. A pending hold is offered to a scanned receipt
  (`GET /receipts/matches`), flagged ones included: a posted copy with the
  same amount upgrades it and keeps the lines, one with another amount
  becomes a new row and the hold, with its lines, stays flagged. A receipt
  that only sets the hold's category sends `needsReview` as it was, since
  categorizing alone would clear the flag.
- **Decisions**: a picked `matchTransactionId` must have the row's amount
  and account (or be a leg this account may claim, see Candidates) and not
  be the copy of a posted bank row nor picked by
  another row of the batch (or of the same confirm); a 0.00 row can only be
  `ignored`; a `duplicate` row takes none (422 `resolution`/`duplicate`).
  `PATCH` locks the batch like confirm does. The bulk endpoint
  (`PATCH /imports/:id/rows`) applies every change in one transaction (any
  refusal rolls them all back, 422 `changes.<index>.<field>`); a change with
  `reset: true` (also on the one-row `PATCH`) first drops the row's
  decision (`resolution` back to `proposed_resolution`,
  `decision`/`decided_at`/`decided_by_user_id` null): "Restore" sends a
  reset alone (a weak match, a guessed or unknown transfer account wait for
  a person again) and "Undo" a reset plus each row's earlier decision. The
  claimed matches of a bulk request are read once and followed in memory
  (`MatchClaims`). A row without a proposal (staged by the previous version
  while both ran) gets its current resolution as the proposal on its first
  decision; one decided before that answers 422 `reset`/`unknownProposal`
  to a reset that sets no `resolution`.
- **Privacy**: rows linked to the partner's private transaction are
  masked in `GET /imports/:id` (`isMasked`), like the ledger.
- **Payer**: personal account -> its owner; joint account -> the card
  holder; a joint row without a card (BPAY, transfers, salary) is joint
  (`null`), unless a rule says otherwise.
- **Confirm**: `new` -> expense/income (`source: import`, `pending` while
  NAB shows no `Processed On`); `auto_matched` -> stamps bank date, bank
  text, card and the bank's status (pending or cleared) on the existing
  row (a row linked to a pending bank row is upgraded and that row
  `superseded`; its category or split lines are untouched, so a split hold
  stays split with its sum intact; a proposed match deleted meanwhile
  becomes a new row; a claimed leg filed under another account moves here
  with its side of the transfer and, only when the bank reference proves the
  claim, a rule learned on the other side's memo that named the old account
  names this one (once the batch is applied, and only when no leg left in
  the old account has another side with the same merchant key: a memo both
  members type stays where it was; confirm reports
  `reconciliation.retargetedRuleCount`) and that memo's linked holder counts
  this account (a claim a person picked moves the leg and teaches nothing);
  when the transfer's
  other account was the importer's guess, the legs that guess flagged
  leave review, since this bank proves where the money went, while a flag
  set for another cause, such as a dropped hold, stays). A match no longer
  there at confirm (deleted, or the proposed or earlier picked leg that
  another import already took) answers 422 `E_IMPORT_MATCH_UNAVAILABLE`
  naming the row and its date (written as the locale writes it), and
  nothing of the batch is applied; a transfer whose other side is already
  filed or decided another way answers 422 `E_IMPORT_TRANSFER_CLAIMED` the
  same way (see "The transfer proof invariant"); a pick made at confirm for the wrong
  account or amount keeps its own 422 field error; `transfer_leg` -> a `transfers` row with this
  account's leg plus the other leg: the standalone movement found at
  staging (turned into a leg), the other account's row of the same upload
  (linked and confirmed with it) or a new leg; `ignored` stays stored.
  `needs_confirmation` rows block the confirm (422 with their ids) until a
  person picks `new`, `auto_matched` (+ `matchTransactionId`),
  `transfer_leg` (+ `transferAccountId`) or `ignored`.
- **Opening balance**: on the account's first import (no opening date, zero
  opening, no earlier batch) the batch keeps `openingBalanceCents(rows)`;
  confirm stores it with `opening_balance_date` = the day before the
  earliest date of the batch or of the ledger rows it linked (a hand entry
  dated before its bank copy), so every one of them counts after it.
- **Concurrency**: confirm locks its batch and the other staged batches of
  the same upload in id order; a deadlock still answers 409
  `E_CONCURRENT_UPDATE`. Learned rules are upserted (`ON CONFLICT`), so two
  confirms learning one merchant never collide.
- **Regex rules** must pass `isSafeRulePattern` (no nested or alternated
  repetition, no backreferences, at most 200 characters); an unsafe stored
  one never runs, and rules only read the first 300 characters of a row.
- **Classify** claims the batch (`classify_started_at`, 409 while another
  run holds it, taken over after 10 minutes), handles at most 500 rows per
  run and saves every 40-row model call as it returns. When the run ends
  (also on a model failure) the claim is released and
  `classify_finished_at` stamped. The batch resource says `classifying`
  while a live claim exists (`classify_run.ts`) and `classifiedAt`: the
  review polls `GET /imports/:id?rows=0` only while `classifying` is true,
  then reloads the rows once. With `QUEUE_DRIVER=sync` the run ends inside
  `POST /imports/:id/classify`, whose answer already says
  `classifying: false`.
- **Reconciliation**: bank balance on the newest row vs opening + ledger
  rows with `COALESCE(bank_date, date) <= dateTo` (pending included).
- **System rules** (`SystemRulesSeeder`, insert-only): category rules when
  a household is created, all of them (transfer rules need the accounts) in
  the production bootstrap and on the household's first import.
- **Deleting** an imported transaction marks its bank row `ignored`, so a
  re-import never brings it back.
- **Duplicates** are kept on cancel (they are settled, not waiting) and
  never counted again by `refreshCounts`: `duplicate_count` is set at
  staging (batches staged before duplicates were stored only count them).
- **Backfill**: `node ace import:nab <file> --account <number|id>
--household <id> [--confirm-auto]` (stages as the owner; `--confirm-auto`
  confirms what `isAutoConfirmable` allows and leaves the rest staged);
  `node ace import:nab --confirm-staged <batchId> --household <id>` confirms
  an already staged batch the same way, without a file or `--account`. It
  acts as the member who uploaded it (staging saw their private rows) and
  refuses when that person is gone or no longer a member. Both flags file a
  new row with the category it has, a tentative one included (the bank's
  vague categories, or an unsure answer of the model after staging): the
  amount is the bank's, and the transaction stays flagged `needs_review`.
  What stays staged is a row with no category, a guessed transfer and every
  `needs_confirmation`. Another household's batch fails as not found, a
  closed one with `E_IMPORT_BATCH_CLOSED`.

## The assistant path (MCP `import` scope)

An assistant connected over MCP with the `import` scope (a switch of its
own, separate from `write`; docs/CONTRACTS.md, "MCP import tools") runs the
same import as the review screen, through the same services, never a
second pipeline:

| Step    | Tool                          | Service call                                                                                          |
| ------- | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| Upload  | `upload_import`               | `ImportService.stage` (same parser, size limit measured as UTF-8 bytes, archive, open-batch refusals) |
| Read    | `get_import_batch`            | `ImportService.rows` + `ImportRowTransformer` (masked for the reader), the triage sheet's choices     |
| Answer  | `answer_import_questions`     | `decideRowsValidator` + `ImportService.decideMany` (all or nothing)                                   |
| Preview | `preview_import_confirmation` | `effectiveRow` / `reviewRowOf` / `confirmActionFor` over confirm's open rows, plus `stateToken`       |
| Confirm | `confirm_import_batch`        | `ImportService.confirm(…, {}, 'all', hooks)`                                                          |

The services take optional hooks the web never passes (`StageHooks`,
`DecideHooks`, `ConfirmHooks` in `app/services/imports/dto.ts`), each run
inside the service's own transaction: `written(trx, …)` at the end of
staging and of `decideMany`, and for confirm `guard(batch, trx)` right
after the batch is locked `FOR UPDATE` (the tool recomputes
`importStateToken` there and refuses a stale one before anything is
applied) and `record(trx, result)` at the end. Each import tool uses them
to write its `assistant_writes` row (`import_uploaded`, `import_answered`,
`import_confirmed`, on an `import_batch` target with the batch id) and to read the grant again `FOR
SHARE`, so switching importing off or disconnecting rolls the call back.
Confirm never decides a row for the person: undecided rows refuse it with
`E_IMPORT_ROWS_UNDECIDED`, as in the app, and every other guard (a closed
batch, a transfer that would count twice, a match no longer available)
stays. The assistant cannot discard, delete or undo a batch, or edit a
balance.

The read tools (`list_import_batches`, `get_import_batch`,
`preview_import_confirmation`) answer any grant, but the bank's text of the
rows (description, merchant, bank category, card suffix, the other leg's
memo, the payee read from them, the file name) only with the `import`
scope (`seesBankText` in `app/mcp/import_view.ts`); without it those keys
are left out. `upload_import` asks for the file byte for byte: a retyped or
cleaned file changes the row hashes and the duplicate step stops working.

## The bank reference and parked legs

NAB writes both sides of a movement between the customer's own accounts
with one reference: `ONLINE <one letter><ten digits> <memo>` on the debit of
one account and on the credit of the other (`internalTransferReference`,
`app/importers/nab/transfer_reference.ts`; case and extra spaces tolerated,
no token = no proof). The parser keeps it on the row (`transferReference`).
For each transfer leg it offers, the context loader reads the reference of
the leg's proven side: the other leg's bank row in its own account
(`import_rows.description_raw`, `ParkedLegs.provenSides`, household-scoped).

- **Equal references prove the match.** The row is `auto_matched` whatever
  the date (within a week of the export's range) or the score. It is the
  only way a leg filed under another account ("parked") is claimed without
  a person, and the only claim that retargets the learned rule.
- **Different references prove another transfer.** A parked leg is not
  offered at all; a leg of the row's own account stays below 80.
- **A reference on one side only proves nothing**: the bank writes it on
  both sides of its own transfers, so the other row is something else. A
  pairing asks; a leg is offered to a person at most.
- **A leg of the row's own account dated up to a week beyond the window**
  (the bank dated one side of its transfer later) is offered too: matched
  alone when the reference proves it, else at most `needs_confirmation`.
- **No reference on either side**: a parked leg is at most
  `needs_confirmation`. The review screen shows the leg's proven side (its
  account, date and memo, `match.provenSide`) so a person does not pick
  blind, and the other eligible candidates (`match.alternatives`, stored as
  `import_rows.match_alternative_ids`) each with its own other side, so two
  equal transfers of one day can be told apart. When that other side is
  the partner's private leg, only `isPrivate: true` shows: no account, date
  or memo.

A parked leg the bank reference proves is offered from any active account
of the household, whatever its institution says: the reference is the
proof. A parked leg nothing proves is offered (to a person, below 80) only
when it sits at the file's own bank. Institutions are free text, so they
are compared trimmed, case-folded and with the importer's known names as
one bank (`canonicalInstitution`: `NAB` and `National Australia Bank`).

**The file's bank decides.** Staging a NAB file treats the importing
account as a NAB account for every same-bank check (parked legs, the
opposite leg at the same bank, the guess), whatever its institution text
says (`importerBank`). An importing account with no institution takes the
importer's bank name (`NAB`) when the file is staged. An account whose
institution names another bank still imports, and the invariant below
still protects it.

Parked legs may be permanent: the household's other member has savings
accounts the importing person can never export, and their legs stay filed
under the savings account the app knew. No rule here assumes a parked leg
will be claimed one day. When a batch of an account holding parked legs
does not reconcile, confirm reports `parkedLegCount` (legs filed there that
its bank never showed) instead of blaming movements before the export
(`missingBefore`). Confirm stores it (`import_batches.parked_leg_count`, with
`retargeted_rule_count`), so a reloaded result page tells the same story.

## First upload of an account that was never exported

The household's savings accounts were known only as one NAB savings
account, so the everyday import filed every internal transfer there. When
another savings account's first export arrives, each of its transfer
credits is either the bank copy of a leg already filed somewhere (claimed by
the bank reference) or a transfer the ledger has never seen. Three reviews
found the same bug through different doors: a row nothing proves files a
new transfer by itself, its other leg lands in another account as a
phantom, and the batch still reconciles. One rule closes every door.

### The transfer proof invariant

While staging a file for account X, a row that would become a transfer leg
that CREATES a transfer (`transfer_leg` with no opposite leg and no match:
no existing leg claimed) files without a person only when:

- **(a)** X is an everyday account (`kind = 'transaction'`) that already
  has a confirmed import batch (one that completed, or whose rows reached
  the ledger), and the rule that names the other account, if any, was not
  moved by a claim that no person has answered since. The bank's default
  rules and the learned ones were written on the everyday memo: there they
  mean what they say.
- **(b)** The household has no confirmed import batch on any other account:
  its very first account, where nothing can have been filed elsewhere.
- **(c)** A rule a person typed in Settings (`origin = 'user'`) decides it.

In (a) and (b) the row must also be a **debit**, or its other account must
not be at the file's bank (a wallet, cash, another bank: no reference can
ever prove those, so they file as they always did). A credit from an
account at the same bank is exactly the one an earlier import may have
filed already: it asks, on the household's very first upload too. Case (c)
still files.

A row that PAIRS with a row already in the ledger (the detector found the
opposite amount in another account) turns that row into the other leg on
confirm: a claim. It files alone only when the bank proves it: both bank
rows carry the same reference (up to a week apart), or neither carries one,
they are at most two days apart and the ledger row is the bank's own
internal transfer (category or `Linked Acc Trns` memo) in the account the
rule or the linked holder names, waiting for its other side. A reference on
one side only, a hand-typed expense, a row in another account or at another
institution, an income the bank never called a transfer, an unproven row 3
to 7 days away: the row asks, the ledger row stays as it is, and only a
person who picks that account turns it into a leg.

A row about to CREATE a transfer first looks at the legs other rows of the
file left over (`spareLegs`): a ledger row that one of them held as its
other side, when that row ended matched to something else already in the
ledger. Example: savings showed R2's credit
first, kept as new; R1 was typed by hand; the everyday file brings both
debits, R2 matches the typed transfer and its credit is left with no debit.
R1 would add a third leg to savings, so when the leftover fits (the proposed
account, the opposite amount, at most two days away) R1 asks with it
proposed, under any rule (a typed one too) and although the references
differ. Accepting turns that credit into R1's other leg; each leftover is
proposed to one row only.

When R2 matched a typed EXPENSE the same question is asked, because nothing
tells whether that money went to savings. If the expense was something else,
accepting is right: one transfer and the expense. If it was one of these
transfers typed as an expense, the person files both debits as transfers to
savings (R1 takes the credit, R2 gets a leg of its own) and deletes the typed
expense, which the bank never showed as a third debit. A leftover staged in
the same upload is never proposed: its own batch decides it.

A pairing with another account's row of the same upload needs the same
proof from that bank row. Once every account of the upload is resolved,
two such rows file only as each other's `transfer_leg`; any row pointing at
a staged row that does not point back (or that asks) asks too. Confirm
checks again, since a person may change or confirm either row:

- **The other bank row is still free**: it files as this transfer, or the
  same reference proves the pair while it waits undecided with this transfer
  proposed. It becomes the leg, whether it points at this row or this row
  points at it, so confirming the second batch never adds a second transfer.
  Of several, the one the reference proves goes first, then one a person
  decided, then the one this row names.
- **The other bank row still asks and no equal reference proves the pair**:
  confirming one batch never answers a question the other batch is still
  asking. This row files with a leg of its own in the other account and the
  other row keeps asking. Answered as this transfer, it is linked to that
  leg; answered as a transfer with a third account, it is another movement;
  answered as new while that leg waits, it is refused (below).
- **The other bank row stands for a transfer with this account already in the
  ledger** (confirmed as it, or matched to a typed one). That transfer's leg
  here decides (`followMatches`):
  - no bank row holds it: this row is its copy and is linked to it, no second
    transfer;
  - another bank row of this account holds it: the two pairs are only
    crossed. With equal transfers A and B and one typed, A's debit and B's
    credit may each match the typed one; both are counted once, and B's debit
    and A's credit are what is left. The same question is asked again for the
    holder's own partner (A's credit), which becomes the leg when it is free.
    A holder with no partner in the upload leaves nothing, so this row files
    with a leg of its own.
  - no reference, and the person turned that typed transfer down for this
    row: it is linked to it all the same, because the other side's bank row
    already matched it; the ledger agrees with the bank's rows and the next
    export brings the other pair.
- **The other bank row is a transfer with a third account and no equal
  reference ties the two** (typed before or picked by a person): that money
  came from elsewhere, so this row files with a leg of its own, which its own
  credit claims in a later export.
- **The other bank row, or the one a crossing leaves, points back (or the
  reference proves the pair) and is something else**: a person decided it as
  an expense, an income or, with the same reference, a transfer with a third
  account, or it reached the ledger that way. The transfer would count the movement twice: 422
  `E_IMPORT_TRANSFER_CLAIMED`, whichever batch is confirmed first.
- **This row is filed as new, and the bank row tied to it was filed as a
  transfer with this account** whose leg here no bank row holds: the same
  money may be in this account twice. The same 422, checked once the whole
  batch is applied, since another of its rows may take that leg
  (`assertNotCounted`).
- **The other bank row was ignored and confirmed**: it counts nowhere, so
  the transfer files with both legs.
- **Nothing proves the pair and this row only points at one that does not
  point back**: the person's transfer gets a leg of its own.

The refusal names the refused row and the one that blocks it (account, row,
date). When the blocking one is the partner's private movement only its
account shows (`isPrivate`). It also answers when staging proved the row's
other side is a ledger row private to the uploader and someone else
confirms. It is never a dead end, and the message names the way out of each
case:

- the money is already in both accounts (the transfer is whole: typed, or
  filed by the other bank row): ignore the refused row;
- it is only in the other account (there it is an expense, an income or, with
  the same reference, a transfer with a third one): keep the refused row as
  new;
- the two rows are different movements: ignore the refused row and type its
  movement in the app. A later export links the bank row of a typed or waiting
  leg to it, and the ignored row never comes back;
- the other one is private, so the person cannot tell the first two apart:
  keep the row as new and, when that is refused too, ignore it.

A decided, unconfirmed other row can also be changed or reset, the refused row
can go to another account, and cancelling the refused batch and uploading it
again pairs its row with an expense or income already in the ledger.

Every other such row is `needs_confirmation` with `transfer_rule_unproven`,
whatever detected it: a learned rule, a bank default rule (`Linked Acc
Trns` -> savings), a linked holder known in one account, the bank's
`Internal transfers` category or a guess. The proposed account stays on the
row, so the person confirms it in one tap or picks another; confirming the
batch untouched is refused (`E_IMPORT_ROWS_UNDECIDED`). A reference-proven
claim of an existing leg is never affected.

"First import" always means "no confirmed import batch for this account",
never the opening balance date: an account created in Settings with an
opening balance is still a first import. The rule lives in one function at
the end of the resolver chain (`TransferProofStep`,
`app/domain/importing/resolver_steps.ts`), after every other step has
spoken, so a future detection signal cannot bypass it.

What asks, and why:

| Row                                                                      | Result                                                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Any credit of a savings, wallet or cash account with no proof            | asks: the rule or holder was learned on the other side       |
| An everyday account's first export (Settings or upload's "New everyday") | asks: it may really be a savings account                     |
| An everyday account's later exports: debits                              | files as before (case a)                                     |
| The household's very first account: debits                               | files as before (case b)                                     |
| A credit from an account at the file's bank (cases a and b)              | asks: an earlier import may have filed it                    |
| A credit from a wallet, cash or another bank (cases a and b)             | files as before                                              |
| A pairing with a ledger row nothing proves (typed by hand, elsewhere)    | asks; the ledger row stays untouched                         |
| A pairing where only one bank row carries a reference                    | asks; the ledger row stays untouched                         |
| A pairing with another account's row of the same upload, unproven        | asks on both rows                                            |
| A proven pairing whose other bank row a person filed as something else   | refused at confirm (`E_IMPORT_TRANSFER_CLAIMED`)             |
| A pairing of the same upload, unproven, whose other row was confirmed    | keeps asking; as that transfer it takes the leg waiting here |
| A row called new while its tied transfer's leg waits here                | refused at confirm (`E_IMPORT_TRANSFER_CLAIMED`)             |
| An unproven opposite row 3 to 7 days away                                | asks (with the same reference: files as a proven pairing)    |
| A rule a person typed                                                    | files (case c)                                               |
| A credit whose bank reference equals a parked leg's proven side          | claims that leg (`auto_matched`, `transfer_filed_elsewhere`) |

### A claim never makes a rule file by itself into the new account

When a proven claim moves a learned rule to the claiming account
(`retarget`, counted by `retargetedRuleCount`), the rule remembers the
account it named before (`merchant_rules.retargeted_from_account_id`). Until
a person confirms a row that rule proposed, every row it matches asks, on
the everyday account too: the new account is proposed
(`transfer.accountId`) with the old one as the alternative
(`transfer.candidateAccountIds`). Both members may type the same memo, and
the other member's next transfer must not land in the new account without
a person. Only a person's answer clears the marker: confirming one of its
rows as a transfer to the new account (the move stays), to the old one
(the rule goes back there) or, with "learn" on and a row whose full memo is
the rule's own, to a third account (the rule now names that account), or
rewriting the rule's pattern or account in
Settings. A third account picked with "learn" off is a one-off, and one
picked for a longer memo the rule reached by its base key (`Emergency (car)`
for `emergency`) teaches that memo its own rule: either way this rule stays
as it was and keeps asking. Ignoring the row, filing it as spending,
a bulk accept (it never sets an account on these rows), a duplicate, or a
priority, payer or category edit answers nothing either.

### What may file a transfer without a person

Every path that, during staging or confirm, creates a transfer, turns a
ledger row into a transfer leg, moves a leg between accounts or changes a
rule's destination or trust, with its guard and the spec that covers it
(`tests/functional/imports/` unless noted):

| Path                                                                                       | Guard                                                                                                                                                                                                                                                                                                                                             | Spec                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ImportConfirmer.transfer` creates both legs (row `transfer_leg`)                          | `TransferProofStep` cases (a)-(c) + the debit rule, and no leftover leg fits (`spareLegs`); else `needs_confirmation`, untouched confirm is 422                                                                                                                                                                                                   | `transfer_proof_matrix` (both matrices, `…credit_whose_debit_matched_a_typed_transfer…`), `savings_never_exported` end to end (both kinds)                                                                                                                                                                                                                       |
| `transfer` reuses a ledger row as the other leg (`existingLeg`)                            | `TransferProofStep` pairing proof (same reference up to a week; with none, the bank's own transfer row in the named account within two days; one side only asks); else asks, and `existingLeg` only takes a row in the picked account (a proven one private to someone else refuses the confirm)                                                  | matrix `pairing` and `late_pairing` doors, `…reference_on_one_side_only…split_expense…`, `…hand_typed_expense_in_the_wallet…`, `…proven_leg_in_another_savings_wins…`, `upload_pairs_matrix` `…partner_confirming…`, `savings_catchup` `…late_savings_credit…`, unit `…ledger_row…only_with_proof`                                                               |
| `transfer` links another batch's staged row (`stagedLeg`)                                  | staging: the same pairing proof from that bank row, then both must end as each other's `transfer_leg` (`unpairedStagedLegs`); confirm: the other row files as this transfer, or still asks and the same reference proves it (with none it keeps asking); tied to this one and filed or decided as something else, 422 `E_IMPORT_TRANSFER_CLAIMED` | `staging` `…links_both_legs_once`, `…never_pair_across_different_references`, `…ask_when_one_side_lacks_the_reference`, `…both_asked_legs…whatever_the_confirm_order`, `…refused_when_the_other_bank_row…`; `upload_pairs_matrix` (both confirm orders, `…never_answers_what_the_other_still_asks`, `…called_new_beside_its_own_transfer_leg…`); `crossed_pairs` |
| `transfer` links the row to a typed transfer's leg here (`followMatches`, `turnedDownLeg`) | no transfer is created: the leg is free, of this amount and between the same two accounts, and the other account's bank row already stands for it, or a person turned it down for another row of the batch while this one was offered no match (match window)                                                                                     | `crossed_pairs` (seeded property, `…matched_a_typed_transfer_is_that_transfers_debit…`, `…two_crossed_pairs…`, `…refused_when_the_row_left_over…`)                                                                                                                                                                                                               |
| `match` -> `moveLeg` moves a parked leg here                                               | the matcher auto-matches a parked leg only when the reference proves it; else a person picks it                                                                                                                                                                                                                                                   | `savings_never_exported` `…claim_their_legs…`, `…parked_legs_are_offered…`                                                                                                                                                                                                                                                                                       |
| `match` links a leg of this account dated late (up to a week)                              | only the same reference auto-matches it; without one it is offered below the auto tier                                                                                                                                                                                                                                                            | `savings_catchup` `…late_savings_credit…`, unit `…late_leg_of_this_account…`, `…late_leg_is_offered_only_after_every_row…`, matrix `…typed_transfers_the_bank_dates_a_day_later…`                                                                                                                                                                                |
| Unattended backfill (`import:nab`, `isAutoConfirmable`)                                    | `--confirm-auto` and `--confirm-staged` confirm only rows the resolver settled (the invariant ran at staging); guessed transfers and asked rows stay; `--confirm-staged` acts as the uploader                                                                                                                                                     | `import_nab_command`                                                                                                                                                                                                                                                                                                                                             |
| Bulk "accept suggested"                                                                    | sets `transfer_leg` only on a guessed transfer (already past the invariant); asked rows carry nothing                                                                                                                                                                                                                                             | web `import-row.spec.ts`; matrix (asked rows stay undecided)                                                                                                                                                                                                                                                                                                     |
| `retarget` moves a learned rule after a claim                                              | proven claims only, never when the memo names another account; sets `retargeted_from_account_id`                                                                                                                                                                                                                                                  | `savings_never_exported` `…claim_moved_asks…`, `…also_names_a_never_exported_account`                                                                                                                                                                                                                                                                            |
| `settleMovedRules` clears the marker                                                       | a person's transfer row to the rule's new or old account, or to a third account with learning on when its full memo is the rule's; nothing else                                                                                                                                                                                                   | `…settles_when_a_person_picks_its_new_account`, `…third_account_settles_there_unless_learning_is_off`, `…longer_memo_filed_under_a_third_account…`, `…keeps_asking_after…ignored_or_filed_as_new`                                                                                                                                                                |
| `RuleLearner.learnFromImport` writes a rule's account                                      | undecided rows teach only what was proposed; guessed transfers teach nothing                                                                                                                                                                                                                                                                      | `rules`, `confirm`                                                                                                                                                                                                                                                                                                                                               |
| `LinkedHolders.remember` (holder -> account)                                               | from confirmed transfers that are not guesses, or a reference-proven claim (`moveLeg`)                                                                                                                                                                                                                                                            | `linked_transfers`                                                                                                                                                                                                                                                                                                                                               |
| `PATCH /rules/:id` (`RulesService.update`)                                                 | `origin = user` and the marker clear only when the pattern or the account changes                                                                                                                                                                                                                                                                 | `…moved_rules_priority_in_settings_keeps_it_asking`, `…rewriting…settles_it`, `rules`                                                                                                                                                                                                                                                                            |

What still files a transfer without a person, plainly: a debit of an
everyday account already imported (or of the household's very first
account) whose rule, holder or guess names the other account; a credit
from a wallet, cash or another bank on those same accounts; any row of a
rule a person typed; a pairing the bank's reference proves on both rows
(up to a week apart), or, when neither row carries a reference, with the
bank's own internal transfer row in the account the rule or holder names
at most two days away; the same two kinds of pairing between two accounts
of the same upload, only when each row ends as the other's leg; and a leg
the reference proves (parked under another account, it moves to the
claiming account). Of those, a row that would create a transfer still asks
when another row of the file left a fitting leg over.

### Upload steps

0. **Before the deploy**: no staged batch may exist in production (Imports
   list). Staging decides each row once (`resolveRows` runs at upload, not
   at confirm), so a batch staged by an earlier version keeps that version's
   decisions. Cancel any and upload again after the deploy.
1. **Create the account with its kind** (Settings, or the upload's "Which
   account is each number?" step: choose **New savings account**). Any
   institution text works: the file's bank decides, and an empty one becomes
   `NAB`.
2. **Everyday first.** Re-import the everyday export up to the same end
   date as the savings exports and confirm it. It must balance.
3. **Then each savings export, one at a time.** Every internal-transfer
   credit must be `auto_matched`, tagged "filed elsewhere", with "Other
   side: <everyday account>, <date>: ONLINE <ref>…" whose reference equals
   the row's own. Interest and gifts are new income. A credit nothing proves
   (dated after the everyday export's end, or a transfer from somewhere the
   ledger does not know) asks: pick its account or keep it as income. The
   staged balance must be balanced once every row is decided.
4. **Confirm.** The result must say balanced, with matched = the number of
   transfer credits and transfers = the rows a person filed as transfers;
   the old savings account loses exactly this account's legs.
5. Repeat 3–4 for the next savings export.
6. **Afterwards**: the old savings account holds only the legs of accounts
   that were never exported. The next everyday import asks once for each
   memo whose rule a claim moved.
