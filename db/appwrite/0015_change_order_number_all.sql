-- 0015: every change order's Number reads like the CRM, sub-numbers too ("CO #12.1 - title"); a number typed as
-- words keeps its words ("Internal CO - title"). 0014 changed whole numbers only. Same rule as changeOrderRow (sync.ts).
update change_orders
set number = (case when btrim(raw->>'jobSpecificNumber') ~ '^[0-9]' then 'CO #' else '' end)
  || btrim(raw->>'jobSpecificNumber') || coalesce(' - ' || nullif(btrim(raw->>'title'), ''), '')
where nullif(btrim(raw->>'jobSpecificNumber'), '') is not null
  and btrim(raw->>'jobSpecificNumber') !~ '^[0-9]+$';
