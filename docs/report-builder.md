# Report Builder: help

Build your own reports on your MeasureSquare CRM data: pick what to report on, the columns, filters, groupings and
totals, then save, run and export. Reports always use your company's latest synced data ("Data as of" on every
report). Nothing you do here changes anything in the CRM.

## Your reports page

Your home page lists:

- **Ready-made reports** (when there are any): reports MeasureSquare made for every company (marked *Created by
  MeasureSquare*). Open them, export them, or **Duplicate** one to make your own version. You can't change the originals;
  MeasureSquare keeps them up to date.
- **Custom reports**: reports MeasureSquare made for your company (marked *Created by MeasureSquare*, same rules), then
  reports you and your colleagues built.
- **Sync CRM data** brings in the latest changes from the CRM (usually under a minute). Data also syncs every night.
  If the last sync was less than 15 minutes ago, it asks you to confirm first.

## Build a report

Click **Build a report**. The steps are on the left; the preview on the right updates when you click **Preview**.

1. **What to report on**: Jobs, Invoices, Purchase Orders, Work Orders, Bids, Quotes or Change Orders.
   Some can be combined in one report: **Bids, Quotes and Change Orders** (any two or all three), and **Purchase
   Orders and Work Orders**. Pick one, then click **+** on another of its group; the rest are greyed out (unselect to
   pick something else). Adding or removing one of the group keeps your other steps; switching to something else
   clears them. See [Several documents in one report](#several-documents-in-one-report).
2. **Columns**: the fields to show, in order (up to 30). Use ↑ ↓ to reorder; give a column its own heading if you like.
3. **Filters**: which records to include (up to 20). For example *Status is any of Sent, Paid*, *Status is not any of Lost, Cancelled* (blanks count as “not any of”), *Balance greater than 0*,
   *Invoice Date this year*. Tick **Ask when running** to let whoever runs the report choose the value each time.
   **Won Date open as of** (Jobs, or *Job: Won Date* elsewhere) keeps jobs that were open on a date: won on or before
   it and not closed by then (no Closed Date, or closed after it). Choose *Today* or a date; with *Ask when running* you
   get a WIP list as of any past date, e.g. 2026-06-30.
4. **Group rows by**: up to two levels, e.g. Company, then Job. Dates can be grouped by day, week, month, quarter or year.
   Each group gets a subtotal and the report a grand total.
5. **Split into columns by**: turns one field into columns, e.g. one column per month, or per Aging bucket.
6. **Values (totals)**: what to add up: Sum, Count, Count distinct, Average, Minimum or Maximum of a field. A value can
   have its own condition, e.g. *Sum of Amount where Status is Paid*.
   **Sum, once per job** is for a Job's figure on Invoices, POs, WOs, Bids…, where a job has many rows (e.g. *Job:
   Contract Total*, *Job: Est. Labor Cost*): it adds each job's figure once, in every group and in the grand total, so a
   summary formula like *Committed ÷ Budget* is right at every level. (Sum would count it once per row; Maximum is right
   per job but its total is only the largest job.) The builder suggests it when you pick Sum or Maximum of a Job figure.
7. **Calculated**: your own formulas with + − × ÷ and brackets, on fields (a calculated column, per row) or on values (a
   calculated total), e.g. `contract_total - pre_tax_total`. Blanks count as 0; dividing by zero shows "–".
   **Dates** (calculated columns): `later_date - earlier_date` is the number of whole days, e.g. lead time
   `bid_due_at - created_on` (negative when the second date is later). `DAYS(later, earlier)` is the same, and
   `TODAY()` is today, e.g. days since created: `TODAY() - created_on`. Days are counted on calendar dates in your
   company's time zone (a job created at 11:30 pm counts as that day). A blank date leaves the result blank, and
   averages skip blanks. Use the *Number* format. Dates can't be added together or used in summary formulas.
8. **Sort and limit**: sort by up to three columns or values; optionally keep only the top N (up to 1,000).
9. **Chart**: a bar or line chart of one or two values.

### Several documents in one report

- A **Document** field says what each row is (Bid, Quote, Change Order; Purchase Order, Work Order). Use it as a
  column, filter on it, group by it or split into columns by it, e.g. totals of Bids vs Change Orders per owner.
- **Columns** can come from any of the chosen documents. A row whose document doesn't have that field shows "–". The
  column list says which documents have such a field, e.g. *Materials (Bids only)*.
- **Filters, Group rows by, Split into columns, Values, Calculated and Sort** use only the fields every chosen
  document has, so nothing is left out without you noticing.
- Fields that mean the same thing are matched: **Number** (the Bid, Quote or Change Order number; it opens that
  record in the CRM), **Date** (Estimate Date on bids and quotes, the change order's date), **Vendor / Installer**
  (the PO's vendor, the work order's installer / subcontractor; give the column your own heading, e.g. Vendor).
- Totals add up across the documents (e.g. Amount of bids plus change orders). Group or split by Document to see them
  apart.

The date control above the preview picks the date range quickly (This month, Last quarter, This year…); it's the same
as a date filter.

### Save and share

- Type a title (otherwise it's named from your choices) and an optional description.
- **Shared with my company** (the default): everyone in your company can see, run, export and duplicate it.
  **Only me**: only you see it.
- Only the person who created a report can change or delete it. Colleagues can **Save my copy** to make their own.
- **Save as a new report** keeps the original as it is.

### Run and export

Open a report from the home page to run it on the latest data. If it has *Ask when running* filters, fill them in and
click **Run**.

- **Download Excel**: a header block (report, company, who ran it, report date, data as of, filters), typed values
  (numbers, money and dates you can calculate with), subtotals and totals as Excel formulas, links to the CRM records,
  and a **Notes** sheet that explains the report in words.
- **CSV**: the matching records, one per row, for other tools.

### Limits

- A report can read up to 50,000 records; narrow it with filters if it has more. The preview shows the first 500 rows;
  exports include them all.
- Splitting into columns: up to 24 text values or 60 date columns.
- Money is shown in dollars; percents as percents. Dates use your company's time zone.

### Good to know

- **Balance** = Amount − Paid − Credits Applied. **Days Past Due** and **Aging** count to the report date and are blank
  when nothing is owed.
- Invoices, Purchase Orders and Work Orders can use every field of their **Job** (shown as *Job: …*), e.g. *Job:
  Pipeline* or *Job: Contract Total*.
- Payments by date, Bills, Expenses and Inventory aren't available from the CRM yet; they show as *Coming soon*.
- **When a bid or quote was sent** isn't recorded by the CRM (only its current status, e.g. Sent or Approved), so there
  is no "proposal sent" date. If your company tracks it, a Job custom date field (e.g. *Proposal Submitted*) appears
  among the fields and works in filters and date formulas.
- **Either … or (OR groups)**: under Filters, **Add an OR group**. A record matches when it matches every filter
  outside the groups, and every filter in at least one group, e.g. *Pipeline is Retail*, and (*Stage is ITB*, or
  *Owner is Ann* and *Amount over 50,000*). Up to 5 groups; filters in a group can be asked when running (left at
  *(All)*, that filter doesn't count; a group left with no filters matches every record). Notes read "Any of: … or …".

## Fields

### Jobs

Your company's own **custom job fields** appear here too (e.g. *Bid Date*, *Designer*), found in your jobs at each sync. Their names come from the CRM where it provides one; otherwise they're made from the field's internal name. Dates, numbers and yes/no fields get that type when every value fits; anything else is text.

| Field | Type | Notes |
|---|---|---|
| Job | Text | Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number. Links to the CRM record. |
| Company | Text |  |
| Contact | Text |  |
| Pipeline | Text |  |
| Stage | Text |  |
| Owner | Text |  |
| Estimator | Text |  |
| Create Date | Date |  |
| Bid Due Date | Date |  |
| Closing Date | Date |  |
| Expected Win Date | Date |  |
| Won Date | Date |  |
| Lost Date | Date |  |
| Closed | Yes/No |  |
| Closed Date | Date |  |
| Amount | Money |  |
| Contract Total | Money |  |
| Contract Total With Change Order | Money |  |
| Est. Material Cost | Money |  |
| Est. Labor Cost | Money |  |
| Est. Other Cost | Money |  |
| Win Probability | Percent |  |
| Lost Reason | Text |  |
| Tags | List (tags) |  |

### Invoices

Plus every **Job** field (listed under Jobs), shown as *Job: …*, from the job the record belongs to.

The **A/R** fields follow the A/R Aging report's rules exactly, so a report built on them matches A/R Aging to the cent: retainage is held out of the buckets, and an invoice without a due date ages from its invoice date. (Balance, Days Past Due and Aging are the simpler versions: retainage included, no due date = Current.)

| Field | Type | Notes |
|---|---|---|
| Invoice | Text | Links to the CRM record. |
| Invoice Date | Date |  |
| Due Date | Date |  |
| Status | Text |  |
| Company | Text |  |
| Contact | Text |  |
| Owner | Text |  |
| Deposit | Yes/No |  |
| Pre-Tax | Money |  |
| Tax | Money |  |
| Amount | Money |  |
| Paid | Money |  |
| Credits Applied | Money |  |
| Balance | Money | Amount − Paid − Credits Applied. |
| Retainage | Money |  |
| Retainage Due Date | Date |  |
| Days Past Due | Number | Days from the due date to the report date, for invoices with an open balance; blank when nothing is owed. |
| Aging | Text | Days past due for invoices with a Balance: Current (not yet due or no due date), 1–30, 31–60, 61–90, Over 90. Blank when nothing is owed. |
| Terms | Text |  |
| A/R Customer/GC | Text | The invoice's billed account, else its job's company; "(No customer)" when neither has one. Same as A/R Aging. |
| A/R Total Open | Money | Amount − Paid − Credits Applied: everything still owed, retainage included. Same as A/R Aging's Total. |
| A/R Open Balance | Money | A/R Total Open − A/R Retainage Held: collectible now. Same as A/R Aging's Open Balance. |
| A/R Retainage Held | Money | Unpaid retainage, up to the amount still owed (payments apply to the non-retainage part first). Same as A/R Aging. |
| A/R Days Past Due | Number | Report date − Due Date (the Invoice Date when there is no due date). Zero or negative = not yet due. Same as A/R Aging. |
| A/R Bucket | Text | Current (not yet due), 1–30, 31–60, 61–90 or 90+ days past due, by A/R Days Past Due. Same as A/R Aging. |
| A/R Priority | Text | High: 60+ days past due. Medium: 1–59 days. Low: current. Same as A/R Aging (no dollar threshold). |
| A/R Terms | Text | The invoice's payment terms, else worked out from its dates ("Net 30"; "Due on receipt"). Same as A/R Aging. |
| Job | Text | Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number. Links to the CRM record. |

### Purchase Orders

Plus every **Job** field (listed under Jobs), shown as *Job: …*, from the job the record belongs to.

| Field | Type | Notes |
|---|---|---|
| Order | Text | Links to the CRM record. |
| Vendor | Text |  |
| Company | Text |  |
| Contact | Text |  |
| Owner | Text |  |
| Vendor Ref | Text |  |
| Category | Text |  |
| Status | Text |  |
| Date | Date |  |
| Delivery Date | Date |  |
| Pre-Tax | Money |  |
| Amount | Money |  |
| Job | Text | Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number. Links to the CRM record. |

### Work Orders

Plus every **Job** field (listed under Jobs), shown as *Job: …*, from the job the record belongs to.

| Field | Type | Notes |
|---|---|---|
| Work Order | Text | Links to the CRM record. |
| Installer / Subcontractor | Text |  |
| Company | Text |  |
| Contact | Text |  |
| Owner | Text |  |
| Type | Text |  |
| Status | Text |  |
| Order Date | Date |  |
| Time | Date |  |
| End Time | Date |  |
| Pre-Tax | Money |  |
| Amount | Money |  |
| Job | Text | Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number. Links to the CRM record. |

### Bids

Plus every **Job** field (listed under Jobs), shown as *Job: …*, from the job the record belongs to.

| Field | Type | Notes |
|---|---|---|
| Bid | Text | Links to the CRM record. |
| Status | Text |  |
| Company | Text |  |
| Contact | Text |  |
| Owner | Text |  |
| Estimate Date | Date |  |
| Expired Date | Date |  |
| Pre-Tax | Money |  |
| Amount | Money | Bid total, including tax. |
| Materials | Money | Materials amount on the bid. |
| Labor | Money | Labor amount on the bid. |
| Profit | Money |  |
| Margin % | Percent | Profit ÷ Pre-Tax, per bid. For a total, use a summary formula: SUM(Profit) / SUM(Pre-Tax). |
| Inactive | Yes/No |  |
| Job | Text | Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number. Links to the CRM record. |

### Quotes

Plus every **Job** field (listed under Jobs), shown as *Job: …*, from the job the record belongs to. The CRM's quote list has no job id, so a quote finds its job by the job number.

| Field | Type | Notes |
|---|---|---|
| Quote | Text | Links to the CRM record. |
| Status | Text |  |
| Company | Text |  |
| Contact | Text |  |
| Owner | Text |  |
| Estimate Date | Date |  |
| Expired Date | Date |  |
| Pre-Tax | Money |  |
| Amount | Money | Quote total, including tax. |
| Inactive | Yes/No |  |
| Job | Text | Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number. Links to the CRM record. |

### Change Orders

Plus every **Job** field (listed under Jobs), shown as *Job: …*, from the job the record belongs to. The CRM's change order list has no job id, so a change order finds its job by the job number.

| Field | Type | Notes |
|---|---|---|
| Change Order | Text | As in the CRM: numbered per job (CO #1, CO #2…), with the title after it when there is one, e.g. “CO #2 - Extra tile”. Not unique across jobs, so show Job next to it. Links to the CRM record. |
| Status | Text |  |
| Date | Date |  |
| Company | Text |  |
| Owner | Text | The CRM’s change order list gives only the owner’s id; the name comes from the company’s jobs, bids and quotes (blank if the owner is on none of them). |
| Pre-Tax | Money |  |
| Amount | Money | Change order total, including tax. |
| Job | Text | Job # and Job Name together, e.g. “1042 - Smith Kitchen”; just the name when the job has no number. Links to the CRM record. |

---

*For MeasureSquare staff:* MeasureSquare reports are managed in **Admin → MeasureSquare reports**: build one with
*+ New MeasureSquare report*, publish it, and give it to every company (customers see it under Ready-made reports) or
assign it to companies on its card (they see it under Custom reports). Built-in reports are there too: assign them to companies, or give one to every company (it then shows under Ready-made reports, with default settings unless the company also has its own assignment). Admin → Report Builder shows each company's custom reports (read-only).
