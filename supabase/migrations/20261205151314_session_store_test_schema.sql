create schema if not exists session_store_test;

create table if not exists session_store_test.sessions (
  session_id text primary key,
  workspace_root text not null,
  state text not null,
  created_at double precision not null,
  updated_at double precision not null,
  constraint sessions_id_format check (session_id ~ '^[A-Za-z0-9_-]{1,64}$')
);

create table if not exists session_store_test.artifacts (
  sha256 text primary key,
  content bytea not null,
  content_type text not null,
  created_at double precision not null,
  constraint artifacts_sha256_hex check (sha256 ~ '^[0-9a-f]{64}$')
);

create table if not exists session_store_test.receipts (
  receipt_id text primary key,
  session_id text not null references session_store_test.sessions(session_id),
  kind text not null,
  payload_json text not null,
  created_at double precision not null
);

create table if not exists session_store_test.checkpoints (
  checkpoint_id text primary key,
  session_id text not null references session_store_test.sessions(session_id),
  commit_sha text,
  snapshot_ref text,
  created_at double precision not null
);

alter table session_store_test.sessions enable row level security;
alter table session_store_test.artifacts enable row level security;
alter table session_store_test.receipts enable row level security;
alter table session_store_test.checkpoints enable row level security;