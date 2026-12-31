# Development process

Finance Stack follows the shared development process in `~/.claude/dev_process/PROCESS.md`: a branch
and a pull request per issue (or per part, when its delivery plan splits it), squash merges into `master`, the shared issue forms and PR titles, and
the shared version calculator. This page adds only what's specific to Finance Stack, and records
where it still does things its own way. The facts the process needs, such as commands and the
default branch, are in the Dev process table in `CLAUDE.md`; the workflow and every CI gate are in
[CONTRIBUTING.md](../CONTRIBUTING.md), and the architecture is in
[ARCHITECTURE.md](ARCHITECTURE.md).

## Differences from the shared process

| Area           | This project                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Why, and whether to converge                                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Changelog      | Each entry is a bold headline and paragraphs with issue or PR links, which the About page renders (`app/lib/changelog.ts`), and every release declares a `**Migration:**` marker (`none`, `backward-compatible`, or `breaking`). A breaking migration also starts its entry `**Breaking:**`, and the changelog gate holds the two together.                                                                                                                                                                                                                                                                                                                | The marker answers whether an operator can roll back by re-pinning the previous image, which the sections don't model (docs/releases.md). Keep.                                                                                       |
| Versions       | A release also sets `app/package.json` (`npm version`), and the changelog gate holds it, the newest section, and the tag together.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The images and the About page report it. Keep.                                                                                                                                                                                        |
| Dependabot     | Nothing is merged by CI: every bump is reviewed and passes the full gate suite (Issue #131).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Converge only if the review load grows: the shared low-risk merge is one job in `ci.yml`.                                                                                                                                             |
| Labels         | Unprefixed areas (`frontend`, `backend`, `database`, `infrastructure`, `architecture`, `performance`, `testing`, `security`, `tech-debt`, `developer-experience`, and `documentation`, which is also a starting label) applied at triage, an `epic` label from before the shared process, and Dependabot's ecosystem labels, all created by hand rather than from `.github/labels.project.json`.                                                                                                                                                                                                                                                                                                                                                      | They work beside the starting labels. Keep.                                                                                                                                                                                           |
| Actions        | Every action is pinned by commit SHA (Issue #131).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The synced workflows are pinned the same way.                                                                                                                                                                                         |
| Decisions      | The guides and issue threads hold the reasoning; `docs/decisions/` holds the costly-to-reverse decisions, starting with seven backfilled from the guides on 2026-11-23.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | New decisions that are costly to reverse get an ADR there, and the guide links to it.                                                                                                                                                 |
| GitHub project | The "Iterative Development - Finances Stack" project (the GitHub project fact), set up before the shared process: Priority runs `P0`–`P3` (`P3` for cleanup, typos, tooling nits, and latent or blocked tech debt) and Size runs `XS`–`XL` (`XL` for epics and multi-phase issues), and its Triage and Roadmap views show more columns than the standard's **Shows** lists. It also keeps an Iteration field, set on most items from before the shared process, which the process doesn't read, and an unused Estimate field.                                                                                                                              | Every existing issue carries these values, and the wider scales sort them better. Keep: `/triage` and `/new-issue` use the five sizes and four priorities.                                                                            |
| Releases       | `release.yml` publishes the GitHub Release as soon as its images boot and verify, not as a draft (`gh release create` with no `--draft`), so release QA on the server comes after publishing. `/release tag` has no draft to publish, but still closes the phase milestone after QA (v1.6.0).                                                                                                                                                                                                                                                                                                                                                              | It predates the shared process. Converge by adding `--draft` to `gh release create` if QA should gate publishing.                                                                                                                     |
| Docs audit     | `/write-docs audit` also checks every guide docs/README.md lists against its source: docs/project-structure.md's tree against `git ls-files`, what's audited and granted against the migrations and `init-db/roles/02-grants.sql`, the triggers a guide gives for a workflow against its `on:` block, and an issue called open against its state. When one figure in a sentence is stale, it checks the others in it, and searches for each.                                                                                                                                                                                                               | All but one of the lines PR #652 corrected were already there at PR #635's audit, two days earlier. Converge when aellington89/dev_process#126 and aellington89/dev_process#44 add the steps.                                         |
| Older issues   | Issues filed before the shared forms keep their descriptive titles, without roadmap ids. So does a new bug in a feature that has no id to number from (#463).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Retitling them adds nothing. New issues use the forms and roadmap ids.                                                                                                                                                                |

## Definition of Ready additions

- [ ] A schema change names its `**Migration:**` marker and how an operator rolls back
      (docs/schema-changes.md).
- [ ] A new server action follows the validation checklist (docs/input-validation.md), and says what
      it records in the audit log (docs/audit-log.md) and which of its refusals refresh the page.
      When another issue builds its UI, the two specs agree on that: #608's focus rule relied on a
      refusal refreshing the page, which #597's spec never said, and review found it (PR #613).
- [ ] A criterion that no race breaks something has a test plan that lists each pair of actions in
      both orders, and the mistake each order catches (docs/testing.md, "Concurrency in
      integration tests"). #607's spec listed one order of its last pair until design review.
- [ ] A change to the deployment (services, profiles, or environment variables) lists what changes
      in both `docker-compose.yml` and `deploy/compose.yml`.
- [ ] The delivery plan's size counts tests and docs, not only app code. A new Playwright spec
      and its docs/testing.md entry are about 170 lines (#118 estimated 150 and shipped 440, 69
      of them app code), or about 300 when it measures a layout at several widths (#525's came to
      363 and #528's to 307; #528 planned 250 to 300 lines in all and shipped 386).
      Estimate a part from the merged PR it mirrors, not a file list: #542
      planned 400, 600 and 650 lines and shipped 478, 1,039 and 1,320, while #477, the tab its
      Part 3 mirrored, had shipped about 1,100. A server-action part runs about two lines of
      test per line of code, and a page with a card and dialogs about one. Estimated that way,
      #543 planned 500 and 400 lines and shipped 497 and 404, #554 planned 500, 900 and 950
      and shipped 615 (besides the generated snapshot), 1,027 and 966, and #555 planned 390 and
      445 and shipped 387 and 484. A card or dialog with a case for each refusal, field, and
      focus target runs about one and a half: #608 planned 340, 390, 240, 290 and 280 and
      shipped 289, 543, 300, 426 and 369. A part that adds a new
      keyboard-operable control counts it on its own, with its focus tests, at about 350:
      #544's Part 2 mirrored #558's 404, planned 420, and opened at 590 (the nav and its test
      were 338) before review's focus fix took it to 807. A part whose criteria are lock,
      race, or rollback cases runs two to three lines of test per line of code, since each case
      needs a second connection and a fixture with something to lose: #394 planned 600, 380
      and 340 and shipped 744 (besides the generated snapshot), 444 and 553, and its importer
      tests came to 370 lines against 180. Leave room for review's tests: #597 planned 420, 420,
      310 and 420 and shipped 519 (besides the generated snapshot), 453, 312 and 503, and its
      last part opened at 402. A fix to a form's fields counts, for each form and mode, a test
      that changes every field and asserts the whole posted form, at about 35 lines, not only the
      fields it fixes: #614 planned 210 lines and shipped 528, 58 of them app code (PR #622).
      A script that calls other programs runs two to three lines of test per line of code, for the
      stub programs and a case for each input it lets through as well as each it refuses. The
      script itself grows as the real programs turn out to differ: #133 planned three at 65, 25
      and 75 lines and shipped 112, 45 and 131, so its parts, planned at 360, 170 and 250,
      shipped 563, 362 and 524.
      A read with integration tests runs two to three lines of test per line of code. List its
      cases by the function or component each one calls, not by criterion, since a read has cases
      no criterion names, such as no end date: #598's spec listed them by criterion and planned
      three parts at 330, 375 and 350, and each shipped as two PRs, at 673, 672 and 521 lines a
      pair. Once each part's cases were listed that way, all nine parts landed within about 75
      lines of their estimates, the largest at 397. Count a case in the part whose code it calls,
      not the part that delivers its criterion: #599's first draft didn't, and its two parts, at
      380 and 360, became four, which shipped 193, 321, 96 and 306. Count the look of what a part
      draws as cases too: a label's size, an outline, dashes, what's drawn over what, and a redraw
      with the same data. #560's chart planned 370 and 130 lines and shipped 439 and 266, and its
      picker and table planned 210 and shipped 333, while its other nine parts landed within about
      60 lines of their estimates. Its first draft, before design review counted by case, had 1,950
      lines in six parts, and it shipped about 3,740 in twelve.
      A prototype's line count runs low: add about two thirds before the fifth for review. #711's
      six parts were counted from prototypes at 1,600 lines and opened at 2,662, each over its count.
      Review then added 15%.
      A change to a figure that a table shows at several levels counts a fixture whose levels all
      differ (Code review additions, Tests), at about 70 lines, even when no figure changes.
      #712's Parts 3 and 4 planned to extend cases whose levels matched, at 340 and 160 lines, and
      shipped 391 and 346. Its other three parts came in under their estimates, or within 11 lines.
- [ ] A change to what a date range shows says what it gives when the range ends after today, starts
      after today, and ends on a day with no data, and compares the pages there. A criterion that
      results stay as they were checks those ranges for a result that's already wrong. #711's
      asked for unchanged results on a range that ended after today, where three tabs showed $0.00
      and Summary didn't. Review found that, and a headline taken from an earlier day (PR #719), so
      the spec changed in three of its parts.
- [ ] The definition of a rate, ratio, or average says what it gives when there's little to divide
      by, and takes both sides from the same rows. #598's effective APR read 36,500% for a card
      paid off on the range's first day and then charged $15 of leftover interest, and double when
      some of the interest was dated before the account opened, where it has no balances. Its spec
      had only a minimum number of days, and review found both once the read was built (PR #646).
- [ ] A figure worked out from others adds up on screen: every amount that goes into it is shown
      beside it. #599's first spec counted a card's recorded interest in the shortfall and showed
      only the pace, so a row read $354.85 needed, a $300.00 pace, and $30.03 short. Design review
      asked for the line that shows the interest.
- [ ] A sentence worked out from figures has its exact words for every pattern the figures can take,
      and says only what they can show. #560's summary line took three design reviews to cover a
      lone month and a yearly budget across two calendar years, and still named the month a yearly
      budget passed its cap when it had stopped and started again, though it may have passed while
      none was in force (PR #676).
- [ ] New text on screen doesn't use the name of something else in the app (a reporting role, a
      status, a tab): search for its words. #599's spec called its line "interest paid", which is
      also a debt role, and that role doesn't count toward the line. The wording came from a design
      review, and code review found the clash only on the last PR, once the card, the guide, and
      the changelog all said it (PR #667).
- [ ] A bug caused by how a library behaves lists every place the behavior reaches, found from what
      triggers it (every form with an `action`), not from how the first place is written. #614's
      fields used `defaultValue`, and a search for that misses New Transaction's description, which
      its plan caught, and a native `<select>`, a checkbox, and the sign-in form, which PR #622's
      reviews found (#623).
- [ ] A change to a form the server renders covers both sides of hydration: what a submit before it
      posts, since the form works without JavaScript, and what the first render reads that can
      differ in the browser, such as the date. #625's spec covered only a submit after it, and
      design review created an account with no balance by pressing Enter early. The date was found
      only by the code review: where it differs, React rebuilds the form and what was typed is
      lost (#662).
- [ ] A change to when something shows, or what it says, lists every sentence of its guide topic
      that states the old rule, found by searching the topic for the thing's name, not only the
      lines the spec happened to cite. #555's plan named two lines, and both reviews of its Part
      2 found two more that had gone false ("The card doesn't appear until a category has had a
      budget.", PR #574). The same goes for what a test suite needs to run: #394's Part 3 added
      `test_balance_rebuild.py` to docs/testing.md's table, while the prose under it still said
      the admin URL was optional, so following it gave a green run that skipped the new tests
      (PR #590). A rule stated in code comments is found by searching the repository for the
      function that holds it, and for the issue's number: #608's list of statements going false
      missed the comment in `app/drizzle/schema.ts`, three lines of docs/project-structure.md, and
      the guide's line in both docs indexes. A name the change removes is searched for in every file,
      SQL included: #711's list missed a seed's comment that named a deleted constant (PR #724).
      A false comment is found by its own words, since it
      may have been copied: #657's spec named the one in `range-colors.ts`, and the dashboard page
      had the same sentence (PR #659). The app's own hints state rules too: #598's list
      missed the **Reporting role** hint in `entity-dialog.tsx` and the guide's step about it, which
      both say what a role feeds (PR #651). Steps a change replaces are found by what they do, not
      by the section that holds them: #133's list had docs/database.md's steps for rebuilding
      `Finances_Test`, and missed an older version of them in the seed's own header (PR #703).
- [ ] A spec that relies on what another program does (its oldest version that works, an option,
      what it records) says that this was tried on the real program, at the oldest version and in
      each setup the docs support. That the option exists isn't evidence. #133's spec chose
      gitleaks 8.19.0 because `gitleaks git --help` worked there, but 8.19.0 crashes on every run,
      and 8.19.1 to 8.19.3 scan the history instead and pass a staged secret (PR #701). Its owner
      check compared folders as Linux's `docker` records them, and the Windows one, which
      CONTRIBUTING.md covers, records `\\wsl.localhost\…` (PR #702).
- [ ] A criterion that something is visible says where: inside its card and on screen, at each width
      from a phone to a desktop. #525's asked only for opacity 1, and its plan changed only that.
      At opacity 1, 15 category rows' buttons were still outside their card from 360px to 820px, and
      a long saved range name pushed its Delete off the row. Planned at 230 lines, it shipped 442
      with the layout it needed and its tests (PR #694). The review of an earlier fix, PR #529,
      had missed this too, and that PR had no screenshots. Name widths between the phone and the
      desktop, and the sidebar both open and collapsed: #528's criteria began with only 375, 1280
      and 1440, sidebar open. At about 710px the balances were cut off too, which came up only
      because someone was using a window that wide.
- [ ] A change that sends users to a state the app already has, such as a refusal, checks that
      state against the Code review additions below, and what falls short gets its own issue.
      #624 made a refusal the normal result of a typo, and its spec kept the forms' messages as
      they were. Review found that six of the eight amount fields don't link theirs to the field
      (#661), so PR #660's refusal test couldn't assert the accessible description.

## Definition of Done additions

- [ ] CI passes: `ci` (every gate in CONTRIBUTING.md: schema drift, seed references, role
      privileges, the changelog, the docs indexes and lint, the dependency audit, lint, types, and tests),
      `image` (deploy-bundle parity and the image scan), `e2e`, and `Title and description`.
- [ ] A schema change ships its migration, and sets or escalates the `**Migration:**` marker on
      `## [Unreleased]`; a `breaking` one also starts its entry `**Breaking:**`.
- [ ] The CHANGELOG entry links its issue or PR, and is in the section that sets the right bump
      (docs/releases.md, "Choosing the bump").
- [ ] A fix's CHANGELOG entry says which figures were wrong, with and without a date range, and what
      happens to data the bug already affected, each checked against the queries or tried, not taken
      from the issue. #641's said that the view with no range was right, which wasn't so for
      Summary's totals, and the entry repeated it. It also said that missed days are filled in,
      which isn't so once the account has closed (PR #717).
- [ ] Before the PR opens, its diff is checked against each of the Code review additions below that
      applies, the Tests ones above all, and the test plan names the ones checked. `/implement` isn't
      told to read them (aellington89/dev_process#114), so PRs keep opening with a gap that a written
      rule covers: #712's Part 3 broke two and its Part 4 one, and each cost a fix round (PR #735,
      PR #736).
- [ ] A new guide in `docs/` is listed in both indexes, docs/README.md and README.md.
- [ ] A change to what the app shows or does has its topic in docs/using-the-app.md, added or
      updated, and the topic was walked through in the running app, step by step. A change only
      an operator sees goes in docs/deployment.md instead. A check against the code
      confirms the labels but not the order of the steps on screen: PR #522's walk-through
      found four wording fixes and five app bugs (#524–#528) after its code review passed.
- [ ] A UI change's PR opens with its before and after screenshots in the description. `gh` can't
      upload images, so upload them with Claude in Chrome from the issue's comment box, without
      posting the comment, and put the URLs in the body before `gh pr create`. The session that
      took them uploads them: a later one can't reach its files, and had to retake all eight for
      PR #659. If Chrome isn't connected, a `claude --chrome` session on the same machine can
      retake and upload them (PR #667). Otherwise say so when handing over, before the PR opens.

## Code review additions

### Data safety

- Migrations come from `npm run db:generate` (docs/schema-changes.md), and the release's
  `**Migration:**` marker tells the truth about rollback.
- Every mutation writes the audit log (docs/audit-log.md).
- A delete's confirmation names what goes with it. When users can first enter rows that a parent's
  delete cascades to, the parent's dialog says so (`hasRatesAndLimits` in
  `delete-account-dialog.tsx`, PR #634, where the spec had only the guide say it).

### Security

- Every page and server action rejects unauthenticated requests and validates its input
  (docs/input-validation.md, and the README's "Security").
- No secret in code, logs, or images (docs/secrets.md); the secret scan runs on every push.
- Every action is pinned by commit SHA.
- Every workflow sets the least `permissions:` its jobs need, for the whole file (`ci.yml`) or on
  each job (`claude.yml`). Without them a job takes the repository's default token scope (#491).
- CodeQL's 0 results on a PR aren't evidence that it fixes an existing alert: a PR's analysis
  reports only on the lines the diff touches, and PRs that fixed nothing show 0 too. Scan the full
  tree of `master` and of the branch with the CodeQL CLI, at the version the check used, and
  compare the two: #491's five alerts showed as 5 and 0 (PR #692). The bundle is on
  `github/codeql-action`'s releases, and the suite for workflows is
  `codeql/actions-queries:codeql-suites/actions-code-scanning.qls`.

### Tests

- A component test cited for an edit changes every editable field and asserts the whole posted
  form. One that checks only the prefill passes with a field unwired (`budget-dialog.test.tsx`,
  PR #547). So does one that changes only the fields a fix touches: #614's first tests passed with
  the amount, opened date, and liquidity wired to post their saved values (PR #622).
- A form's refusal is tested on every field that can have an error: what was typed is posted, not
  dropped, with the message under the field, `aria-invalid`, the accessible description, and no
  alert. A dialog that shows an alert only for a message no field shows hides the refusal when a
  field is unwired: removing the credit limit's error passed all 15 tests
  (`rates-and-limits-dialog.test.tsx`, PR #621).
- A test of a date window has a row that starts inside the window, not on its first day: a
  yearly cap from March, with January spending. While every fixture starts on the window's
  first day, a window that starts at the row's own date passes too (`budgets.test.ts`, PR #557).
  To check a case like this, change the boundary in the code and see which test fails.
- A filter or a threshold is tested with what's just outside it, and checked by loosening it, not
  only by removing it. Both PRs here had broken each rule in turn, and review still found a gap in
  each: #599's interest read, whose only other charge had no role, passed all 41 tests with all
  four debt roles counted (`balance-transfers.test.ts`, PR #667), and its half-cent threshold,
  tested only with a credit, passed all 99 at `> 1` (`balance-transfer-payoff.test.ts`, PR #665).
  Give a fixture values just past the limit from the start: every month over its cap in #560's
  summary cases was over by $100, so a limit of `>= 100` passed them all, with this rule already
  written here (PR #676). A minimum is also tested at the minimum itself, and well past it. The
  hook's tests refused gitleaks 8.18.4 and 8.19.3 and accepted 8.30.1, so all 33 passed with 8.20.0,
  the minimum, refused, and with every 9.x refused (`pre-commit.test.ts`, PR #701).
- A test that matches source text with patterns has a case for every alternative in them, checked by a
  script that cuts each one in turn, not from a list written by hand. PR #727's reply said that every
  alternative had a case, from such a list. The next review found several without one, and the
  script then made 140 cuts and found more (`daily-balance-reads.test.ts`).
- A test that something is left out, or a before-and-after comparison, has a row to leave out. The
  test seed has no Restricted Asset account, so the two "excludes Restricted Asset" cases in
  `net-worth-drilldown.test.ts` can't fail. Nor could identical JSON from `master` and the branch
  have shown a dropped `in_net_worth` filter ("a restricted asset" in `closed-account-totals.test.ts`,
  PR #719).
- Rows added up in a subquery before a join are tested with two rows for one key. Without the
  `GROUP BY`, a day with two interest charges counted twice in the effective APR, and all 89 tests
  passed (`debt-cost.test.ts`, PR #726).
- A fixture's rows differ in whatever the code chooses by. Both categories in #560's had the same
  months, so a version that looked for the chosen one only in the latest month, and one that dropped
  the gap before its first month, passed all 52 tests (`budget-chart-view.test.ts`, PR #675).
  In a table with levels, each level needs a sibling, or an account, its type and its category all
  have the same figures, and a type's row can read its category's with every test passing. Feed each
  level's call the other levels' values, and see a test fail (`debt-service-summary.test.tsx`,
  PR #735; `liabilities-drilldown.test.ts`, PR #736).
- A figure on screen is matched whole, as a string with its sign, arrow and unit. `/12\.50%/` also
  matches "-12.50%", so all 2,337 unit and component tests passed with the card's `Math.abs()`
  removed or its arrows swapped (`dashboard-presentational.test.tsx`, PR #740). Look for this when
  a formula moves: `Math.abs()` did nothing until the new function returned a signed percent.
- A page's choice among reads (by a search parameter, say) sits in a pure helper with unit
  tests, not inline in `page.tsx`: few tests render a page (`dashboard-summary-page.test.tsx`
  does), so swapping its branches passes (`readBudgetFigures()` and `budgetHistoryBounds()` in
  `budget-view.ts`, PR #566, Issue #555).
- A line a change adds beside an existing state, on a condition, gets an assertion that it's
  absent in that state's existing tests: they find the old line with `getByText`, which still
  passes with both printed (`queryByText(/^No category budgets/)` in
  `budget-progress-card.test.tsx`, PR #574, where dropping `total !== null` passed all 28 tests).
- A test that asserts rows were removed, or left unchanged, first asserts they were there: a
  `before` that is empty passes whether the code runs or not. #394 shipped four such checks
  across two PRs (a delete test whose seed wrote no history, PR #589; two importer tests whose
  account had none, PR #590). Remove the call or the lock under test and see which assertion
  fails, and let a comment name only that one: PR #587's comment credited a balance check
  with guarding #465, where only the lock-waiter count did.
- A new refusal is also tested with each input it must still let through, alone and on a fresh
  fixture. The test that saved an APR and then a credit limit, on one card, never reached the new
  rule for an empty first change, so a version that refused every card with only a limit passed
  all three action suites (PR #613).
- A pair of actions that lock the same rows is raced in both orders. To check the second, move one
  read ahead of its lock and see which test fails: a rate change that read its account's type, or
  the type's category, too early stored a rate on an asset and passed every other test
  (`liability-terms.test.ts`, PR #617).
- Controls that keep each other's change while it loads are each pressed first as well as second.
  **›** and **This month** were tested only as the second, and passed all 57 tests with the line
  that shares their change removed (`latest-address.test.tsx`, PR #681).
- What a drawing's spec gives a reason for is asserted: a label's font size, fill and outline, and a
  line's dashes. Each could be broken with all 62 tests passing. So is what the tooltip's highlight
  covers, with the highlight on the month to each side (`chart-accessible-names.test.tsx`, PR #678).
- A check that nothing is logged is tried in a run of the whole file, with the guard it tests
  removed. React logs a bad attribute, such as `NaN`, once per name, so an earlier test can use it
  up and the check then can't fail. Look for the value being set instead
  (`chart-accessible-names.test.tsx`, PR #678).
- A read that takes an optional end date is tested without one too, the page's default, with a value
  that changes today, an account closed today, and one with no balance row for today. Fixtures dated
  in the past never reach that branch, and without the last, a read that took its as-of date from
  the balance row passed all five tests (`debt-cost.test.ts`, PR #642). When a criterion covers
  several figures, each one's read is in the case cited for it: #711's only case for a later opened
  date read a past range, so the **Accounts** tab, which has no range, was untested (PR #724).
- A test cleanup that switches from a fixed name or id to a new one for each run still removes what
  a killed run left, audit rows included. The fixed one did that unasked: #656's first version
  removed a killed run's account but left its audit rows (`deleteTestAccountAuditRows()`).
- Text that points to another part of the page names it by its title, and is tested when that part
  isn't shown. "Long-term, not in the overall figure" matched no title on the tab, and still showed
  when only long-term accounts had a limit, so there was no overall figure
  (`credit-lines-card.tsx`, PR #650).

### Layout

- A class behind a breakpoint has a test at a width that reaches it, checked by weakening the class
  as well as removing it. #525's layout tests stopped at 768px, so all 10 passed without
  `lg:min-w-16`, and a case that a review proposed for it still passed at `lg:min-w-12`
  (`row-actions-visibility.spec.ts`, PR #694).
- Do both for every class the change adds, in a run, and list in the test plan each class and what
  was tried. PR #698's description said that every class had been broken in turn, but
  `@3xl:grid-rows-2` had only been applied at every width, never removed, and `text-right` hadn't
  been tried. All 41 tests passed without either. One review worked the widths out from the classes
  and found nothing; the next removed the classes and found both (`accounts-layout.spec.ts`).
- A test of where text ends measures the text, with a `Range`, not its element's box. The box
  of a balance ends at the row's edge however the figure in it is aligned: without `text-right`, a
  figure stopped 57px short and the test still passed (`misaligned()` in `accounts-layout.spec.ts`,
  PR #698).
- A layout test sets the widths it depends on in the page, and doesn't rely on how wide today's text
  is. #525's 1024px case first needed a 136px badge to fit a 144px line exactly, so a new label, a
  font, or a scrollbar would have failed it with nothing broken.
- A layout is also checked with scrollbars that take room, as on Windows. Playwright's headless
  Chromium hides them, and #525's 144px line was 123px with them. Use a temporary config that
  spreads `playwright.config.ts` and its `use`, and adds
  `launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] }` to `use`.
- Text that can be cut short is read as it's shown, to check that two rows still differ. With
  scrollbars, two debt roles that count differently both read "Debt — interest …" at 1024px. Three
  review passes had gone by before one looked (`entity-card.tsx`, PR #694).

### Accessibility

- A control that unmounts or turns into another element when pressed (a row's Delete, a link
  that becomes a disabled button at a bound, a **This month** that only an earlier month shows)
  sends focus to one that stays, with a test that presses it, re-renders the result, and asserts
  `document.activeElement`. Test a refusal the same way: it revalidates the page, which can
  remove the control that opened the dialog, or the row it acts on. PR #547 and PR #566 were
  found dropping focus to `<body>` in review, after specs that named the Tab order but not where
  focus goes after a press, and PR #572 after a refusal, which its spec didn't name.
- A test of where a canceled dialog returns focus also opens it with `fireEvent.click`, with
  another control focused first. Like Safari's mouse click, that doesn't focus the button, while
  `user.click` does, so only it shows a dialog that returns focus to whatever had it before
  (`rates-and-limits-card.test.tsx`, PR #630; the Budget tab's five dialogs, #631).
- A clean axe run isn't evidence for the contrast of SVG text, such as a gauge's figure: axe
  reports it as `incomplete`, not as a violation (docs/testing.md, "Color contrast is a model").
  #657's test plan cited axe for its gauges until design review tried it on `#eeeeee` text.

## Testing

| Level              | Tool                                                                                        | Where it runs                             |
| ------------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Static             | ESLint, TypeScript, and the gates in CONTRIBUTING.md                                        | CI (`ci`, `image`), and each gate locally |
| Unit and component | Vitest: `test:unit` and `test:jsdom` in `app/`                                              | CI (`ci`)                                 |
| Integration        | Vitest `test:integration` against PostgreSQL, and the importer's `pytest` suite             | CI (`ci`)                                 |
| End to end         | Playwright (`app/e2e/`)                                                                     | CI (`e2e`)                                |
| Release QA         | The deploy and backup smoke workflows, then the upgrade in docs/deployment.md on the server | Weekly and on change, then by hand        |

## Release

- **How:** [docs/releases.md](releases.md). `/release` runs the shared calculator
  (`node scripts/dev-process/release.mjs next`), closes the section with `prepare`, sets the
  `**Migration:**` marker and `app/package.json`, and opens a `Release: vX.Y.Z` pull request from
  `release/vX.Y.Z`; the tag on `master` follows the merge.
- **No floors:** `.github/release.json` isn't needed. A migration doesn't raise the bump by itself;
  a breaking one is a major through its `**Breaking:**` entry.
- **What it builds:** `.github/workflows/release.yml`, on a `v*` tag, runs the changelog gate and
  `release.mjs verify`, then builds, boots, and verifies the four published images and the deploy
  bundle (`scripts/pack-bundle.sh`) before it pushes them, and then publishes the GitHub Release
  itself, not as a draft (see Differences).
- **Open alerts:** before preparing, list the open Dependabot alerts on what ships
  (`gh api 'repos/{owner}/{repo}/dependabot/alerts?state=open'`), each with its fix's PR, and ask
  whether to release without them. Comment `@dependabot rebase` on a PR that's red only for
  something `master` has since fixed ("Stale red checks", below). PR #586's `semver` fix waited
  that way through v1.9.0 and v1.10.0. The shared steps don't ask yet
  (aellington89/dev_process#127).
- **Installing it:** docs/deployment.md and deploy/README.md.

## Upgrades

- **Dependabot** opens npm (`app/`), pip (`importer/`), Docker, Compose, and GitHub Actions updates
  weekly against `master`, titled `Upgrade: bump …`, and nothing is merged by CI (see Differences).
- **Changelog:** a bump that ships but changes nothing an operator notices goes under
  `### Dependencies`, a patch; one they notice, such as a service's new major, under `### Changed`.
- **High risk:** Node majors (the images and CI move together, as in Issue #211), PostgreSQL majors
  (`pg_dump` must match the server), Next.js majors, and Metabase or GlitchTip versions that migrate
  their own databases one way. A patch can carry a backported changeset (Metabase 58.41, PR #457),
  so check by booting old → new → old on a restored backup, not from the version number.
- **Image pins:** every image is pinned in both `docker-compose.yml` and `deploy/compose.yml`, and
  Dependabot edits only the first. Make the same edit in `deploy/compose.yml` on its branch and run
  `./scripts/check-deploy-parity.sh`, or the `image` job fails (#413, #456; the note in
  `.github/dependabot.yml`).
- **Stale red checks:** a Dependabot PR that failed on an advisory in something else stays red after
  the fix reaches `master`, since nothing reruns it. When an advisory fix merges, comment
  `@dependabot rebase` on each open PR that failed on it. PR #586 failed only on `vite` and
  `shadow`, which PR #588 fixed the same day, and was still red five days later.
- **dev_process:** after `/upgrade dev-process`, run
  `cmp app/scripts/docs-lint.mjs ~/.claude/dev_process/lib/docs-lint.mjs`, and copy the file
  again if they differ. The docs gate runs that copy, since CI has no dev_process checkout, and
  `.dev-process.json` doesn't list it, so the sync leaves it behind.
- **Stored data:** Drizzle migrations (docs/schema-changes.md). The `**Migration:**` marker says
  whether an upgrade can be rolled back by re-pinning the previous image.

## Automation

| Automation                                    | Trigger                                  | Lives in                                                                   |
| --------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------- |
| Lint, types, tests, and the gates             | Pushes to `master`, `v*` tags, and PRs   | `.github/workflows/ci.yml` (`ci`, `image`, `e2e`)                          |
| Dev process check                             | The same                                 | `.github/workflows/ci.yml` (in `ci`)                                       |
| Secrets, lint, and types                      | Every local commit                       | `.githooks/pre-commit`, turned on by `npm install` in `app/`               |
| Secret scan                                   | Pushes to `master`, every PR, and weekly | `.github/workflows/secret-scan.yml`                                        |
| Code scanning (CodeQL)                        | Pushes to `master`, PRs, and weekly      | GitHub's default setup, in the repository's settings, with no file here    |
| Backup and deploy smoke tests                 | Weekly, and PRs that touch their scripts | `.github/workflows/backup-smoke.yml`, `.github/workflows/deploy-smoke.yml` |
| Check the tag, publish images and the Release | A `v*` tag                               | `.github/workflows/release.yml`                                            |
| Dependency update PRs                         | Weekly                                   | `.github/dependabot.yml`                                                   |

The shared workflows (the PR standards check, the Claude review, `@claude`, labels, triage, and the delivery plan's record of merged PRs) are
in the process's "What's automated".

## Repository setup

- The `master` ruleset requires `ci`, `image`, `e2e`, and `Title and description`.
- Squash merging only, with the PR title as the commit message, and automatic deletion of head
  branches.
- The Claude review needs the `CLAUDE_CODE_OAUTH_TOKEN` and `DEV_PROCESS_SSH_KEY` secrets; it's
  skipped with a notice if either is missing.

## Terms

| Term             | Meaning                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- |
| Profile          | An optional Compose service set, listed in `COMPOSE_PROFILES`: `bi`, `errors`, or `edge` |
| Migration marker | A release's `**Migration:**` line: `none`, `backward-compatible`, or `breaking`          |
| Lookups          | The reference tables the migrate job seeds, such as the transaction categories           |
| Deploy bundle    | The release's compose files and scripts that a server installs (deploy/README.md)        |

## Known gaps

- Nothing checks that a Dependabot bump that ships has its `### Dependencies` entry when it
  merges. The docs audit before a release looks for one (PR #496's `lucide-react` bump was found
  that way, in PR #504), and `/release` asks again.
- A grouped bump can carry a security release that nothing here flags: the audit gates and
  Dependabot alerts read GitHub's advisory database, which can lag a project's own advisories.
  `next` 16.5.2 fixed eight, five of them HIGH, and PR #596 merged it as a routine bump. Read the
  release notes of every version a bump crosses before merging it.
