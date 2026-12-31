# Using the app

How to do the everyday tasks in the Finance Stack app: finding your way around, keeping your
accounts and transactions up to date, and reading the dashboard. It's for whoever uses the app.
Installing and running the stack are in the [README](../README.md) and
[Deployment & exposure](deployment.md).

## Find your way around

The sidebar on the left reaches every part of the app, and each part has tabs along the top.

1. Sign in at `/login` with your **Username** and **Password**, then select **Sign in**.
2. Use the sidebar to open a part of the app:
   - **Dashboard**: your money at a glance, with the tabs **Summary**, **Personal Accounting**,
     **Transactions**, **Accounts**, and **Work Expenses**. Each tab has a second row of tabs
     for a closer look, such as **Net Worth**, **Assets**, and **Liabilities** under
     **Summary**.
   - **Accounts**: every account, grouped into **Assets** and **Liabilities**.
   - **Settings**: your transaction categories and account types.
   - **Admin**: the reference tables every view computes from. Only an admin sees it.
   - **About**: the version you're running, and what changed in each release.
3. To make more room, collapse the sidebar with **Toggle Sidebar**, the button at the top of
   the page. Select it again to expand the sidebar.
4. Select **Sign out** at the bottom of the sidebar when you're done.

**Tips**

- ⌘+B on a Mac, or Ctrl+B elsewhere, collapses and expands the sidebar.

**Good to know**

- The app remembers a collapsed sidebar in this browser for a year, and every page opens with
  it collapsed until you expand it again. On a phone-sized screen, the menu starts closed on
  every load.
- While the sidebar is collapsed, Tab skips its hidden links.
- A tab that says "This drilldown is coming soon." has no content yet.
- A new user can't sign up. Whoever runs the app creates each user
  ([Authentication](auth.md)).

## Add an account

Add each bank account, card, loan, or other holding you want to track, so its transactions have
somewhere to go.

1. Select **Accounts** in the sidebar.
2. Select **+** beside the account type you want, such as **Checking Account**. With no
   accounts yet, select **Create one** instead.
3. Fill in **Account Name**, and pick an **Account Type**.
4. Optionally, fill in:
   - **Liquidity**, how quickly the account turns into cash. **Inherit from type** uses the
     type's default, which shows beneath it.
   - **Account Identifier**, such as the last four digits, shown after the account's name.
   - **Opened Date**.
   - **Initial Balance**, the balance on the day you start tracking it.
5. Select **Create Account**.

**Tips**

- Enter a liability's **Initial Balance** as a negative amount: a card that owes $1,250 starts
  at -1,250.00.

**Good to know**

- **Initial Balance** is saved as an **Opening Balance** transaction, which you can change
  later on the **Transactions** tab.
- The **Accounts** page lists only the types that already have an account. To add the first
  account of another type, go to `/accounts/new`.
- Account types are managed in **Settings** ([Manage categories and account types](#manage-categories-and-account-types)).

## Edit, close, or delete an account

Change an account's details, close one you no longer use, or remove one you added by mistake.

1. Select **Accounts** in the sidebar, then the account's name.
2. Change what you need on **Edit Account**, and select **Save Changes**.
3. To close the account, set its **Closed Date** and save.
4. To delete the account instead, select **Delete Account**, then **Delete Account** again to
   confirm.

**Tips**

- Close an account rather than delete it: its history stays in your balances and reports.

**Good to know**

- An account with transactions can't be deleted, and nor can one a recurring transaction
  uses. An account opened with a non-zero **Initial Balance** has its opening transaction, so
  close it instead.
- An account counts in the dashboard's balance totals, such as net worth, through the day before
  its **Closed Date**. From that date on it doesn't, and earlier dates still include it. With a
  date in the future, it counts until then.
- A deleted account can't be restored.
- An account with rates and limits can't change to a type outside the liability categories
  until they're deleted. Its opened date can't be after its first change, and its closed date
  can't be before its last.
- Deleting an account deletes its rates and limits.
- Account pickers list open accounts only. A transaction or recurring transaction on a closed
  account keeps it when you edit it.

## Record a transaction

Record money coming in or going out of an account, when it isn't imported from a file.

1. Open **Dashboard**, then the **Transactions** tab.
2. In **New Transaction**, fill in:
   - **Description**, such as "Grocery Store".
   - **Date**.
   - **Amount**: negative for money leaving the account, positive for money arriving.
   - **Account**, the account it happened in.
   - **Related Account**, optionally, the other account in a transfer or payment.
   - **Transaction Type**, such as **Expense**, **Income**, or **Internal Transfer**.
   - **Category**.
3. Select **Submit**.

**Tips**

- Record a transfer as two transactions, one in each account, each naming the other as its
  **Related Account**: -500.00 in checking and 500.00 in savings. An account's balance counts
  only its own transactions.

**Good to know**

- Balances update as soon as you save.
- **Amount** takes a dollar amount with up to two decimals, and a sign, `$`, or commas between
  thousands if you like: `$1,234.56` becomes 1234.56 when you leave the field. Anything else,
  such as `10k` or `(50.00)`, stays as you typed it, and the save is refused.
- Pressing Enter in **Amount** saves only a plain amount, such as 1234.56 or -50.00.
- Transactions the importer adds reach your balances as soon as it imports their file
  ([Importer](importer.md)).
- What "today" means for a date is the database server's date, which can turn over in the
  evening where you are ([Database](database.md#recurring-transactions)).

## Find transactions

Narrow the **Transactions** list to the rows you're looking for.

1. Open **Dashboard**, then the **Transactions** tab.
2. Use the filters above the list. They combine, so each one narrows the list further:
   - The date range, which reads **Select dates...** until you choose one
     ([Choose a date range](#choose-a-date-range)).
   - **All descriptions...**, to pick one or more descriptions.
   - **Amount, e.g. 50.00**, for an exact amount. Press Enter to apply it.
   - The account, type, and category lists, each taking one or more.
3. Select a column heading to sort by it, and again to reverse the order.
4. Use **Previous** and **Next** below the list to move between pages.
5. Select **Clear All** to show every transaction again.

**Tips**

- The filters are in the page's address, so you can bookmark a filtered list.
- **Columns** chooses which columns the list shows.

**Good to know**

- The app remembers your choice of columns in this browser for a year.

## Edit, duplicate, or delete a transaction

Correct a transaction, repeat one with small changes, or remove one.

1. Open **Dashboard**, then the **Transactions** tab, and find the transaction.
2. Use the buttons at the end of its row:
   - **Edit transaction** opens its fields in the list. Change them and select **Save**.
   - **Duplicate transaction** opens a copy beneath it. Change any field and select
     **Save copy** to add it as a new transaction. The original is unchanged.
   - **Delete transaction** shows its date, description, and amount. Select
     **Delete Transaction** to confirm.

**Tips**

- Duplicate a transaction to record a repeat of it, such as this month's bill, and change only
  the date and amount.

**Good to know**

- One row is open at a time. Opening another while you have unsaved changes asks
  **Discard changes?**: select **Keep editing** to go back, or **Discard changes** to move on.
- A deleted transaction can't be restored.
- Deleting a transaction a recurring transaction created doesn't bring it back: that's how to
  skip one date.

## Set up a recurring transaction

Have the app record a transaction that repeats, such as rent, pay, or a subscription, on each
date it's due.

1. Open **Dashboard**, then **Transactions**, then the **Recurring** tab.
2. Select **Add recurring transaction**, the **+** on **Recurring transactions**.
3. Fill in the transaction's fields as you would for a single one: **Description**,
   **Amount**, **Account**, **Related Account**, **Transaction Type**, and **Category**.
4. Under **Repeats every**, enter a number and choose a unit: every 2 weeks, or every 3
   months.
5. Set **Next date**, the first date to record, and optionally **Ends**, the last date it may
   fall on.
6. Check the sentence beneath, which previews the next dates and how many transactions the save
   adds now, then select **Add**.

**Tips**

- To pause one, edit it, clear **Active**, and select **Save Changes**. Turning it back on
  skips the dates it was paused for.
- A transfer repeats as two recurring transactions, one for each account.

**Good to know**

- The app checks for due transactions every hour while it's running, and records each one on
  its own date, never ahead of it. Saving one with a **Next date** in the past records every
  date it missed, up to a year back.
- A monthly one on the 31st falls on the last day of shorter months, then returns to the 31st.
- One on a closed account stops at the close date and shows **Paused — account closed**.
- Deleting a recurring transaction keeps the transactions it already recorded.
- [Database](database.md#recurring-transactions) has the details.

## Set a budget

Set a spending cap for a category, per month or per year, and change or stop it later. A budget
carries forward each month until you change it.

1. Open **Dashboard**, then **Personal Accounting**, then the **Budget** tab.
2. Select **Add budget** on **Current budgets**.
3. Choose a **Category**. Only categories without a budget are listed.
4. Choose a **Period**, **Monthly** or **Yearly**, and enter the **Amount**.
5. Select **Add**. The budget is listed with its period, its cap, and **Since**, the month the
   cap started.

**Tips**

- To change a budget's period or amount, select its edit button, then **Save Changes**. Its
  category can't change.
- To stop a budget, select its stop button, then **Stop budget**. You can add one for that
  category again at any time. Once every budget is stopped, the list says so, and **Spending vs.
  budget** still lets you look back at earlier months.
- With a [monthly total](#set-a-monthly-total) set, a budget that would go over it isn't saved.
  The dialog says how much is available to that budget, such as "This budget would go over the
  monthly total. Up to $700.00 a month is available for it." Lower the amount, or raise the
  total first.

**Good to know**

- Every change applies from the current month on, as the dialog says. Earlier months keep the
  cap they had, and you can't set a cap for an earlier or a later month.
- Changing a budget twice in one month keeps only the last change. Changing it back to last
  month's cap leaves it as if you hadn't changed it.
- The month is the database's, which is in UTC, so a new month starts in the evening in US time
  zones. A dialog opened after that says "The month has changed. Reload to see this month's
  budgets." and doesn't save.
- **Add budget** is unavailable once every category has a budget.
- A category with a budget can't be deleted. Stop the budget first, and the category's budget
  history is deleted with it.
- [Database](database.md#budgets) has the details.

## Set a monthly total

Set the amount you have to budget each month, so your category budgets must fit inside it. Like
a budget, the total carries forward each month until you change it.

1. Open **Dashboard**, then **Personal Accounting**, then the **Budget** tab.
2. Select **Set total** on **Current monthly total**, the card above **Current budgets**. If you
   have budgets, the dialog says under the **Amount** field what they add up to each month now.
3. Enter the **Amount**, then select **Set total**. The card shows the **Total**, the amount
   **Allocated** to your budgets, the amount still **Available**, and **Since**, the month the
   total started.

**Tips**

- To change the total, select **Edit total**, then **Save Changes**.
- To stop the total, select **Stop total**, then **Stop total** again in the dialog. Budgets can
  then be any amount, and you can set a total again at any time.
- A yearly budget counts against the total as a twelfth of its cap, rounded up to the cent, so a
  $1,000.00 yearly budget counts $83.34. While a total is set, its row in **Current budgets**
  shows that share under the cap, such as "$83.34 a month".

**Good to know**

- A budget that would take **Allocated** past the total isn't saved, and the dialog says how much
  is available to it: "Up to $700.00 a month is available for it", with the yearly figure too for
  a yearly budget. With nothing left, it says so. A budget that uses up exactly what's available
  is saved.
- The total can't be less than what's allocated: "The total can't be less than the $3,250.00
  allocated to category budgets." Lower or stop a budget first.
- Every change applies from the current month on, as the dialog says, and earlier months keep the
  total they had. Changing the total twice in one month keeps only the last change, and the
  month is the database's, as for a budget.
- **Spending vs. budget** shows your month's spending against the total as its first gauge,
  **Total spending** ([See spending against your budgets](#see-spending-against-your-budgets)).
- [Database](database.md#the-monthly-total) has the details.

## See spending against your budgets

See how much of each budget, and of your monthly total, you've spent this month, or this year for a
yearly budget, and look back at how an earlier month ended.

1. Open **Dashboard**, then **Personal Accounting**, then the **Budget** tab.
2. Read **Spending vs. budget**, the first card. Each budget has a gauge with its category
   and the percent of its cap you've used. Under it are what you've spent, the cap and the
   period, such as "$472.10 of $600.00 · Monthly", and then what's left, such as "$127.90 left".
3. With a [monthly total](#set-a-monthly-total) set, the first gauge is **Total spending**: the
   month's spending in every category, including those with no budget, against the total, such as
   "$2,140.00 of $3,000.00 · Monthly", then "$860.00 left".
4. A budget you've gone over, or the total, shows an alert icon and **Over by**, such as "Over by
   $72.40". After **Total spending**, the gauges are listed by the percent used, highest first, so
   every budget you've gone over comes first.
5. To look back, select **Previous month** (**‹**) under the card's title, and **Next month**
   (**›**) to come forward. The month shown is between them. On an earlier month, **This month**
   returns to the current one.

**Tips**

- The gauge is green up to 80 %, yellow above 80 % up to the cap, and red past it.
- The card's description names the period each kind of budget covers, such as "Monthly budgets:
  December 2026. Yearly budgets: 2026." The total counts as a monthly budget. On an earlier month
  it reads, for example, "Monthly budgets: November 2026. Yearly budgets: January–November 2026."
- The month is in the page's address, such as `?month=2026-11`, so you can bookmark it, reload
  it, or go back to it.

**Good to know**

- Spending is the category's **Expense** transactions minus its **Refund** transactions, dated in
  the current calendar month for a monthly budget, or the calendar year for a yearly one. A
  transaction already entered for a later day in that period counts. No other type counts, so
  **Work Expense** and **Internal Transfer** transactions don't.
- The period is judged by today's cap, so a cap you changed this month judges the whole month.
- The percent rounds toward the cap: it reads "100%" only exactly at the cap, and $600.50 of
  $600.00 reads "101%".
- Past 150 %, the gauge stays at its end, and the percent still shows how far over you are.
- When refunds exceed spending, the gauge reads 0 %, the spending shows as a negative amount,
  and more than the cap is left.
- An earlier month shows how it stood at its end. Each budget is judged by the cap it had then,
  so a cap you add, change or stop later doesn't change how the month reads. A monthly budget
  counts that month's spending, and a yearly one counts January 1 through the month's last day,
  so a yearly cap you set later in the year doesn't appear. To see a whole past year, look at its
  December.
- **Total spending** counts the same transactions as a budget, Expense minus Refund, in every
  category, so spending spread over categories with no budget still shows. It's always the first
  gauge, and on the current month its cap is the **Total** on **Current monthly total**. On an
  earlier month it shows the total you had then, against that month's spending, and a month
  before your first total has none.
- With a total set and no category budget, the card shows **Total spending** and says "No
  category budgets are in force in December 2026."
- **›** is unavailable on the current month, and **‹** on the earliest month with a change to a
  budget or to the total: months before you set either aren't judged.
- A month with no budget in force says so, such as "No budgets were in force in March 2026.",
  and keeps the month controls. Once every budget and the total are stopped, the current month
  says "No budgets are in force in December 2026."
- A month in the address that isn't a real month, is in the future, or is before your first
  budget or total shows "That month can't be shown" with the months you can choose, and a
  **This month** link. **Current budgets** still shows below it.
- **Current budgets** always lists the budgets in force today, whichever month the card shows,
  and a change there applies from this month on.
- The card doesn't appear until you've set a budget or a monthly total. No date range changes it,
  neither the one on **Month by month** nor the one on the other **Personal Accounting** tabs.
- The month is the database's, which is in UTC, so a new month starts in the evening in US time
  zones.
- [Database](database.md#budgets) has the details.

## See a budget month by month

See one budget's spending against its cap in each month, to tell whether a category runs over
regularly or went over just once.

1. Open **Dashboard**, then **Personal Accounting**, then the **Budget** tab.
2. Find **Month by month**, the card under **Spending vs. budget**. It covers the last 12 months
   and starts on the most-used budget in the latest of them.
3. To see another budget, choose it under **Category**, the first control on the card.
4. To see other months, select the date range beside it, **Last 12 months (default)**, and choose
   one as on the other tabs ([Choose a date range](#choose-a-date-range)).
5. Read the line above the chart, which sums it up, such as "Dining, January–December 2026: over
   its cap in 3 of 12 months with a monthly budget."
6. Read the chart. Each bar is what you'd spent, and the line across it is the cap you had in that
   month, which steps where you changed it. A month over its cap has a red bar with an alert icon
   above it.
7. Point to a month for its figures, such as "$672.40 of $600.00" and "Over by $72.40".

**Tips**

- With the keyboard, press Tab until you reach the chart, then use the left and right arrow keys to
  move from month to month.
- The category and the dates are in the page's address, so you can bookmark a view, reload it, or
  go back to it.
- A screen reader gets a table of every month after the chart, with its budget, what was spent, the
  cap, and how far over it was.

**Good to know**

- A monthly budget's bar is that month's spending. A yearly budget's is the year's spending through
  that month, so the bars add up and start over each January. The line under the controls says which
  you're looking at. Spending is counted as on **Spending vs. budget**
  ([See spending against your budgets](#see-spending-against-your-budgets)).
- For a yearly budget, the line above the chart says when it went over, not in how many months,
  such as "Travel, January–December 2026: passed its yearly cap in September 2026."
- This month's yearly bar can be lower than its gauge on **Spending vs. budget**. The gauge counts
  transactions already entered for later months this year, and the bar stops at the end of this
  month. So the chart can start on another budget than the first category gauge.
- A month with no budget in force has no bar and no line, and reads "No budget".
- Where a budget changed between monthly and yearly, a dashed line marks the first month of the new
  period, such as "Yearly from Jun 2026".
- A month whose refunds exceed its spending has a bar below zero.
- A date range covers whole months: June 15 to August 3 shows June, July, and August. It ends no
  later than the current month and starts no earlier than the first month you set a category
  budget, since months before that aren't judged. With only a start or an end, it runs through this
  month, or from that first one.
- A range that holds none of those months shows "Invalid date range" with the dates you can choose.
- A new range keeps the category you're looking at. If it had no budget then, the card says so, such
  as "Dining had no budget from January to March 2026. Choose another category."
- The date range changes only this chart, and **‹** and **›** change only the gauges.
- The card doesn't appear until you've set a category budget. A monthly total alone doesn't show it.

## Choose a date range

The **Summary**, **Personal Accounting**, and **Work Expenses** tabs, and the **Transactions**
list, show the dates you choose. The dashboard tabs show the last 30 days until you do. On the
**Budget** tab, the date range is on the **Month by month** card, changes only that card, and
starts at the last 12 months ([See a budget month by month](#see-a-budget-month-by-month)).

1. Select the date range, at the top of the tab, or on the **Month by month** card.
2. Choose a range in one of these ways:
   - Under **Quick select**, choose **Last 7 days**, **Last 30 days**, **This month**, or
     **This year**.
   - Below those, choose **Last** or **This**, a number, and **Days**, **Weeks**, **Months**,
     or **Years**, then select **Apply**.
   - Pick a start and an end date on the calendar, or type them as `YYYY-MM-DD`, then select
     **Apply**.
3. To go back to the default, open it again and select **Clear**.

**Tips**

- To keep a range you use often, set it up under **Quick select** and select **Save as…**,
  name it, and select **Save**. It's listed under **Saved**, and you can delete it there.

**Good to know**

- Saved ranges are kept in this browser, up to 10 of them.
- **Personal Accounting** can also group its figures by **Day**, **Week**, **Month**, and
  more, and filter by description, account, and category.

## Track a balance transfer

Follow a card's promotional balance to see whether it'll be paid off before the promo ends.

1. Record the transfer as transactions first ([Record a transaction](#record-a-transaction)).
2. Select **Accounts** in the sidebar, then the card's name.
3. On **Balance transfers**, select **Add balance transfer**.
4. Pick the **Transfer posting**, the transaction on this card, and its **Fee** if it had one,
   or **No separate fee**.
5. Fill in **Promo end date** and **Promo APR (%)**, then select **Add**.

**Tips**

- Each transfer shows what's left to pay, or **Paid off**. The **Liabilities** tab on the
  dashboard tracks every card's transfers together.
- Record the card's own APR too
  ([Record a card's or loan's rates and limits](#record-a-cards-or-loans-rates-and-limits)).
  **Needed / mo** on the **Liabilities** tab then covers the interest on the rest of the card's
  debt, and the line under it names the APR.

**Good to know**

- Only liability accounts have **Balance transfers**.
- Once a card has an APR, the interest you were charged in the last 3 months, or since the
  transfer if that's later, counts toward what you're paying. It's the "+ … interest paid"
  line under **Pace / mo**, and it's why recording an APR can improve the status. Only interest
  in a category whose **Reporting role** is **Debt — interest accrued** counts
  ([Manage categories and account types](#manage-categories-and-account-types)).
- **Needed / mo** can come out a little high for a card that charges no interest on purchases
  because of its grace period.
- Correcting the posting corrects the transfer, since its amount and dates come from the
  transaction.

## Record a card's or loan's rates and limits

Keep an account's APR and credit limit, with the dates they changed, so its history is there
alongside today's terms.

1. Select **Accounts** in the sidebar, then the card's or loan's name.
2. On **Rates and limits**, select **Add a change**.
3. Set **Effective from** to the date the change took effect.
4. Fill in **APR (%)**, **Credit limit**, or both, and select **Add**.
5. To correct a change, select the pencil button beside it, then **Save Changes**.
6. To remove one, select the trash button beside it, then **Delete** to confirm. The change
   before it, if there is one, then applies from that date.

**Tips**

- Add older changes from old statements, in any order.
- A new change starts with the values in force on its date, so change only what's different.
- Once these are in, the **Liabilities** tab shows
  [what your debt costs and how much credit you use](#see-what-your-debt-costs-and-how-much-credit-you-use),
  and an APR also changes the figures for that card's
  [balance transfers](#track-a-balance-transfer).

**Good to know**

- Only liability accounts have **Rates and limits**.
- A change applies from its date until the next one, so enter old rates with the date they
  started.
- A change can't be dated before the account's opened date, after its closed date, or after
  today.
- Clearing a value means it isn't set from that date.
- Two changes can't share a date: edit the one that's there.

## See what your debt costs and how much credit you use

Find the average rate on your debt, what a month of interest comes to, and how much of your
credit limits is in use.

1. Record each account's APR, and its credit limit if it has one, first
   ([Record a card's or loan's rates and limits](#record-a-cards-or-loans-rates-and-limits)).
2. Select **Dashboard** in the sidebar, then **Liabilities** under **Summary**.
3. Read the second row of cards:
   - **Weighted APR**: the average rate on your debt, where a bigger debt counts for more.
   - **Monthly interest**: about what a month of interest on that debt comes to.
   - **Credit utilization (current liabilities)**: how much of your limits is in use, with
     what's still available, or how far over you are, under it. Its color shows how high it is:
     gray at 0%, dark green from 1%, light green from 10%, yellow (dark gold in the light theme)
     from 30%, and red from 50%.
4. On **Debt Mix**, look under **By APR** for how much you owe at each rate. **Not set** is debt
   with no APR.
5. On **Cards and lines**, see how much of each account's limit is in use, in the same colors.
   The end of the gauge is the limit. Past it, the pointer stays at the end, and the line under
   the gauge says **Over by** how much.
6. On **Liability Performance**, select a category, then an account type, to see each account's
   APR under its name, such as "21.99% APR · 20.14% effective":
   - The first is the **stated** rate, the one you recorded.
   - The **effective** rate is what you were really charged: the interest in the date range, as
     a yearly rate on your average balance.

**Tips**

- The two rates differ when part of the balance is on a promo, when the rate changed during the
  range, or when a card charged no interest on purchases because of its grace period.
- To see an earlier month, choose it as the date range ([Choose a date range](#choose-a-date-range)).

**Good to know**

- The cost figures appear once an account has an APR, and the credit figures once one has a
  credit limit. A balance transfer's promo APR alone isn't enough.
- Only debt with an APR is counted, and **Weighted APR** says how much that is. What's left on a
  balance transfer counts at its promo APR until the promo ends.
- Figures use the rates and limits in force on the last day of the date range, or today's when
  the range ends later.
- **Monthly interest** is an estimate. A statement compounds daily, so it can differ a little.
- An effective APR needs at least 28 days in the range with something owed, and interest
  recorded in a category whose **Reporting role** is **Debt — interest accrued**
  ([Manage categories and account types](#manage-categories-and-account-types)).
- A month's interest posts on one day, so a range of about a month that happens to hold two
  postings shows about twice the effective APR. The default 30 days does on a few days a year.
  A whole month, or a longer range, is steadier.
- A long-term account's limit, such as a home equity line's, isn't in **Credit utilization**. It
  has its own gauge, under the others on **Cards and lines**. When only long-term accounts have
  a limit, there's no **Credit utilization** card.
- [Database](database.md#liability-terms) has the details.

## Manage categories and account types

Add your own transaction categories and account types, so your transactions and accounts are
grouped the way you think about them.

1. Select **Settings** in the sidebar.
2. On **Transaction Categories** or **Account Types**, select **+** to add one. To change or
   remove one, select the edit or delete button on its row. The two buttons appear when you
   point at the row or reach one with Tab, and always show on a phone or tablet.
3. Fill in **Name**, and for an account type its **Category**.
4. For a transaction category, choose a **Reporting role** only if it should count toward the
   debt totals, the effective APRs, or the balance transfer projections on the **Liabilities**
   tab. Leave it as **None — not used by any report** otherwise.
5. Select **Add**, or **Save Changes** when editing.

**Tips**

- An admin manages **Account Type Categories** and **Transaction Types** the same way, on
  **Admin**.

**Good to know**

- Rows with a padlock ship with the app and can't be changed or deleted, because the dashboard
  counts on them.
- A category, type, or account type that's in use can't be deleted.
- An account type can't move out of the liability categories while any of its accounts has
  rates and limits.

## Check which version you're running

See the version you're running and what each release changed.

1. Select **About** in the sidebar.
2. Read the release history. **Current** marks your version.

**Tips**

- The version also shows at the bottom of the sidebar.

**Good to know**

- Each release is marked **No migration**, **Backward-compatible migration**, or **Breaking
  migration**, which tells whoever runs the app whether going back to the previous version
  needs a database restore ([Deployment & exposure](deployment.md)).
