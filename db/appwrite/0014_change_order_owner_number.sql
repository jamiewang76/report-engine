-- 0014: Change Orders get an Owner, and Number reads like the CRM ("CO #1", "CO #1 - Extra tile").
--
-- The CRM's change order list gives only ownerId, so the sync names the owner from the same company's
-- jobs, bids and quotes (which carry ownerId and ownerName). Number restarts at 1 on each job
-- (jobSpecificNumber), with the change order's title after it when there is one.
-- This backfills the rows already cached; the next sync keeps them up to date.

alter table change_orders add column if not exists owner_name text;

update change_orders
set number = 'CO #' || (raw->>'jobSpecificNumber') || coalesce(' - ' || nullif(btrim(raw->>'title'), ''), '')
where raw->>'jobSpecificNumber' ~ '^[0-9]+$';

with names as (
  select org_id, raw->>'ownerId' as owner_id, min(owner_name) as owner_name
  from (
    select org_id, raw, owner_name from deals
    union all select org_id, raw, owner_name from bids
    union all select org_id, raw, owner_name from quotes
  ) x
  where raw ? 'ownerId' and owner_name is not null
  group by 1, 2
)
update change_orders co
set owner_name = n.owner_name
from names n
where n.org_id = co.org_id and n.owner_id = co.raw->>'ownerId';
