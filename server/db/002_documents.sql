-- Business documents that lived as JSON files under DATA_DIR (2026-12-17): projects, spaces and
-- their published versions, websites, bookings, enquiries, activity, visit counts, the upload
-- catalogue, queued notices and settings. Read and written by src/docStore.js once
-- DOCUMENT_STORE=postgres; until then these tables stay empty (additive migration).
--
-- Each row keeps the document's text exactly as the API wrote it. `json`, not `jsonb`: jsonb
-- reorders keys, and a draft's revision (src/draftRevision.js) is a hash of its text, so a
-- reordered draft would read as "changed in another tab"; jsonb also refuses \u0000. Nothing here
-- reads inside a document (no generated columns, no checks on its fields): PostgreSQL's ->> fails
-- on a whole document once any string in it holds \u0000 or a lone surrogate, which a guest's
-- message can, and the file store has always kept those. The keys are columns, checked; the
-- document's own id fields are checked by the migration tool and written from the same key.
--
-- References between documents stay soft (no foreign keys), as in the file store: deleting a
-- project keeps its spaces, and a project's bookings, stats and activity outlive it. The
-- migration tool (scripts/migrate-documents.js) reports dangling references instead.
--
-- Down: drop table app.document_import_items, app.document_imports, app.settings, app.outbox,
--   app.asset_records, app.stats, app.activity, app.leads, app.reservations, app.sites,
--   app.scene_versions, app.scenes, app.properties; drop function app.refuse_change();

-- A project (data/properties/<id>.json).
create table app.properties (
  id text primary key check (id ~ '^[a-z0-9-]+$'),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now()
);

-- A space's draft (data/scenes/<id>.json). Scene ids may hold capitals (store.js sceneId);
-- the lower-case index refuses two ids a Windows folder would have taken for one file.
create table app.scenes (
  id text primary key check (id ~ '^[A-Za-z0-9-]+$'),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now()
);
create unique index scenes_lower_id on app.scenes (lower(id));

-- A published version of a space (data/scenes/<id>@<n>.json): what visitors read. Never changed
-- once written (rule 3); the trigger below refuses an update. No foreign key to app.scenes: a
-- version can outlive its draft in the file store, and is kept rather than dropped.
create table app.scene_versions (
  scene_id text not null check (scene_id ~ '^[A-Za-z0-9-]+$'),
  version integer not null check (version > 0),
  doc json not null check (json_typeof(doc) = 'object'),
  created_at timestamptz not null default now(),
  primary key (scene_id, version)
);

create function app.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'A published version is never changed once written (%).', tg_table_name
    using errcode = 'restrict_violation';
end $$;
create trigger scene_versions_immutable before update on app.scene_versions
  for each row execute function app.refuse_change();

-- A project's website: draft, published copy, schedule (data/sites/<project>.json).
create table app.sites (
  property_id text primary key check (property_id ~ '^[a-z0-9-]+$'),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now()
);

-- One booking request, stay, event, waitlist entry or team mark: a row each, in the order of the
-- project's list (data/reservations/<project>.json); `id` is the booking's own id.
create table app.reservations (
  property_id text not null check (property_id ~ '^[a-z0-9-]+$'),
  id text not null check (id <> ''),
  position integer not null check (position >= 0),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (property_id, id)
);
create index reservations_order on app.reservations (property_id, position);

-- An enquiry (data/leads/<id>.json).
create table app.leads (
  id text primary key check (id ~ '^[A-Za-z0-9_-]+$'),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now()
);

-- Who did what (data/activity/<project>.jsonl, one line each, in the order written).
-- `_unfiled` holds spaces in no project, as the file store does.
create table app.activity (
  seq bigint generated always as identity primary key,
  property_id text not null check (property_id ~ '^[a-z0-9_-]+$'),
  entry json not null check (json_typeof(entry) = 'object')
);
create index activity_recent on app.activity (property_id, seq desc);

-- Visit totals per project and month (data/stats/<project>/<yyyy-mm>.json).
create table app.stats (
  property_id text not null check (property_id ~ '^[a-z0-9-]+$'),
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (property_id, month)
);

-- The upload catalogue: who owns an upload, where its files went, their checksums
-- (data/asset-records/<id>.json). The files themselves stay on disk or in R2.
create table app.asset_records (
  asset_id text primary key check (asset_id ~ '^[A-Za-z0-9_-]+$'),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now()
);

-- Booking notices waiting to be sent again (data/outbox/<id>.json).
create table app.outbox (
  id text primary key check (id ~ '^[A-Za-z0-9_-]+$'),
  doc json not null check (json_typeof(doc) = 'object'),
  updated_at timestamptz not null default now()
);

-- Small server-wide records (data/<key>.json): the month's Claude token count ('ai-usage'), and
-- which store holds the documents ('document-store'), so neither mode starts on a stale copy.
create table app.settings (
  key text primary key check (key ~ '^[a-z0-9-]+$'),
  doc json not null,
  updated_at timestamptz not null default now()
);

-- The migration tool's record of each run, and of what it last wrote per document, so a second
-- run can tell "the files changed since" (safe to update) from "the API changed it here since"
-- (kept, or a conflict when both changed: never overwritten).
create table app.document_imports (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  source text not null,
  summary json not null
);
create table app.document_import_items (
  collection text not null,
  key text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  imported_at timestamptz not null default now(),
  primary key (collection, key)
);

-- Only the server's own connection reads these, as with app.users.
alter table app.properties enable row level security;
alter table app.scenes enable row level security;
alter table app.scene_versions enable row level security;
alter table app.sites enable row level security;
alter table app.reservations enable row level security;
alter table app.leads enable row level security;
alter table app.activity enable row level security;
alter table app.stats enable row level security;
alter table app.asset_records enable row level security;
alter table app.outbox enable row level security;
alter table app.settings enable row level security;
alter table app.document_imports enable row level security;
alter table app.document_import_items enable row level security;
