-- B0: Bids, Quotes and Change Orders (Report Builder datasets) and each company's Job custom fields.
-- Customer data like deals/invoices: org-scoped by RLS (org_id = app.org_id, see 0008), full CRUD for re_app.
-- Money columns are dollars (the CRM API sends integer cents; src/lib/sync.ts converts).

-- ---------- Bids (GET /api/Bids, list summary) ----------
create table if not exists bids (
  org_id text not null,
  id text not null,
  number text,
  title text,
  status text,
  deal_id text,
  deal_name text,
  job_number text,
  account_name text,
  contact_name text,
  owner_name text,
  estimate_date date,
  expired_date date,
  amount numeric,              -- totalAmount
  pre_tax_total numeric,
  profit numeric,              -- profitAmount
  materials numeric,           -- materialsAmount
  labor numeric,               -- laborAmount
  is_inactive boolean,
  created_on timestamptz,
  last_updated_on timestamptz,
  raw jsonb not null,
  synced_at timestamptz not null default now(),
  primary key (org_id, id)
);
create index if not exists bids_org_estimate_date on bids (org_id, estimate_date);
create index if not exists bids_org_deal on bids (org_id, deal_id);

-- ---------- Quotes (GET /api/Quotes, list summary; no job id, only job number) ----------
create table if not exists quotes (
  org_id text not null,
  id text not null,
  number text,
  status text,
  deal_id text,                -- not in the list; kept null (joined to the job by job_number)
  deal_name text,
  job_number text,
  account_name text,           -- companyName
  contact_name text,
  owner_name text,
  estimate_date date,
  expired_date date,
  amount numeric,
  pre_tax_total numeric,
  is_inactive boolean,
  created_on timestamptz,
  last_updated_on timestamptz,
  raw jsonb not null,
  synced_at timestamptz not null default now(),
  primary key (org_id, id)
);
create index if not exists quotes_org_estimate_date on quotes (org_id, estimate_date);
create index if not exists quotes_org_job_number on quotes (org_id, job_number);

-- ---------- Change orders (GET /api/ChangeOrders, list summary without its items; no job id) ----------
create table if not exists change_orders (
  org_id text not null,
  id text not null,
  number text,
  title text,
  status text,
  co_date date,                -- "date"
  deal_id text,                -- not in the list; kept null (joined to the job by job_number)
  deal_name text,
  job_number text,
  account_name text,
  amount numeric,              -- total
  pre_tax_total numeric,
  created_on timestamptz,
  last_updated_on timestamptz,
  raw jsonb not null,
  synced_at timestamptz not null default now(),
  primary key (org_id, id)
);
create index if not exists change_orders_org_date on change_orders (org_id, co_date);
create index if not exists change_orders_org_job_number on change_orders (org_id, job_number);

-- ---------- Job custom fields found in each company's jobs (refreshed after every deal sync) ----------
create table if not exists job_custom_fields (
  org_id text not null,
  id text not null,            -- the key in the job's properties, e.g. bid_date
  label text not null,
  type text not null check (type in ('text', 'number', 'money', 'date', 'boolean')),
  job_count integer not null default 0,   -- jobs with a value
  synced_at timestamptz not null default now(),
  primary key (org_id, id)
);

-- ---------- Access: same as the other customer tables (0008) ----------
grant select, insert, update, delete on bids, quotes, change_orders, job_custom_fields to re_app;

do $$
declare t text;
begin
  foreach t in array array['bids', 'quotes', 'change_orders', 'job_custom_fields'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_org', t);
    execute format(
      'create policy %I on %I to re_app
         using (org_id = current_setting(''app.org_id'', true))
         with check (org_id = current_setting(''app.org_id'', true))', t || '_org', t);
  end loop;
end
$$;
