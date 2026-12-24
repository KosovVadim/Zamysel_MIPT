-- Физтех.Замысел: единый граф. Клиенты никогда не получают доступ к БД напрямую.
create table users (
  id uuid primary key, login text not null unique, name text not null,
  password_hash text not null, demo boolean not null default false,
  created_at timestamptz not null default now()
);
create table sessions (
  token_hash text primary key, user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create table projects (
  id uuid primary key, name text not null, icon text not null, preset text,
  demo boolean not null default false,
  seq integer not null default 0, -- номер последнего события, растёт под блокировкой строки
  trusted_sources text[] not null default '{}',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table memberships (
  id uuid primary key, project_id uuid not null references projects(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('owner','member')),
  created_at timestamptz not null default now(), removed_at timestamptz,
  unique (project_id, user_id)
);
create index memberships_user on memberships(user_id) where removed_at is null;
create table invitations (
  id uuid primary key, project_id uuid not null references projects(id) on delete cascade,
  created_by uuid not null references memberships(id) on delete cascade,
  token_hash text not null unique, expires_at timestamptz not null,
  used_by uuid references users(id) on delete set null, used_at timestamptz, revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index invitations_project on invitations(project_id);

create table schemas (
  project_id uuid not null references projects(id) on delete cascade, type text not null,
  version integer not null, definition json not null, -- json, а не jsonb: порядок полей важен для карточки
  primary key (project_id, type)
);
create table views (
  project_id uuid not null references projects(id) on delete cascade, id text not null,
  position integer not null, definition json not null, primary key (project_id, id)
);
create table objects (
  id uuid primary key, project_id uuid not null references projects(id) on delete cascade,
  type text not null, title text not null, fields jsonb not null,
  schema_version integer not null, version integer not null,
  text_version integer not null, text_hash text not null, -- версия, в которой менялся индексируемый текст
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  updated_by uuid not null references memberships(id) on delete cascade, deleted_at timestamptz,
  foreign key (project_id, type) references schemas(project_id, type)
);
create index objects_list on objects(project_id, type, updated_at desc, id) where deleted_at is null;
create index objects_status on objects(project_id, (fields->>'status')) where deleted_at is null;
create index objects_assignee on objects(project_id, (fields->>'assigneeId')) where deleted_at is null;
create table edges (
  project_id uuid not null references projects(id) on delete cascade,
  from_id uuid not null references objects(id) on delete cascade, relation text not null,
  to_id uuid not null references objects(id) on delete cascade,
  primary key (from_id, relation, to_id), check (from_id <> to_id)
);
create index edges_to on edges(to_id, relation);
create table sources (
  id uuid primary key, project_id uuid not null references projects(id) on delete cascade,
  object_id uuid not null references objects(id) on delete cascade,
  source text not null, external_id text, url text, revision text, checksum text not null,
  imported jsonb not null, -- последние значения источника: база для слияния с ручными правками
  fetched_at timestamptz not null, checked_at timestamptz not null,
  status text not null default 'ok' check (status in ('ok','unverified')), reason text,
  unique (project_id, source, external_id)
);
create index sources_object on sources(object_id);
create table attachments (
  object_id uuid primary key references objects(id) on delete cascade,
  object_key text not null, mime text not null, size integer not null, sha256 text not null,
  status text not null check (status in ('pending','processing','ready','failed')),
  reason text, pages jsonb -- извлечённый текст по страницам
);
create table transfers (
  id uuid primary key, project_id uuid not null references projects(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade, token_hash text not null unique,
  direction text not null check (direction in ('upload','download')),
  object_id uuid references objects(id) on delete cascade, object_key text not null,
  name text not null, mime text not null, size integer not null, expires_at timestamptz not null
);
create table events (
  project_id uuid not null references projects(id) on delete cascade, seq integer not null,
  id uuid not null unique, object_id uuid references objects(id) on delete cascade,
  kind text not null, version integer, changes jsonb not null, -- [{path, from, to}]
  actor_id uuid not null references memberships(id) on delete cascade,
  channel text not null check (channel in ('web','mcp','system')),
  created_at timestamptz not null default now(), primary key (project_id, seq)
);
create index events_object on events(object_id, seq desc);
create table revisions (
  object_id uuid not null references objects(id) on delete cascade, version integer not null,
  snapshot jsonb not null, primary key (object_id, version)
);
create table chunks (
  id uuid primary key, project_id uuid not null references projects(id) on delete cascade,
  object_id uuid not null references objects(id) on delete cascade, text_version integer not null,
  position integer not null, section text, page integer, text text not null,
  tsv tsvector not null, embedding real[], model text
);
create index chunks_object on chunks(object_id);
create index chunks_tsv on chunks using gin(tsv);
create table requests (
  member_id uuid not null references memberships(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade, request_id text not null,
  body_hash text not null, result jsonb not null, created_at timestamptz not null default now(),
  primary key (member_id, project_id, request_id)
);
create table outbox (
  object_id uuid not null references objects(id) on delete cascade,
  kind text not null check (kind in ('extract','embed')), text_version integer not null,
  status text not null default 'pending' check (status in ('pending','processing','failed')),
  attempts integer not null default 0, next_at timestamptz not null default now(),
  created_at timestamptz not null default now(), error text, primary key (object_id, kind)
);

create table oauth_clients (
  id uuid primary key, name text not null, redirect_uris jsonb not null,
  created_at timestamptz not null default now()
);
create table oauth_requests (
  id text primary key, client_id uuid not null references oauth_clients(id) on delete cascade,
  redirect_uri text not null, state text not null, challenge text not null,
  expires_at timestamptz not null, used boolean not null default false
);
-- Подключение принадлежит человеку, а не проекту: доступ всегда определяет членство.
create table oauth_grants (
  id uuid primary key, client_id uuid not null references oauth_clients(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade, revoked boolean not null default false,
  created_at timestamptz not null default now(), last_used_at timestamptz
);
create table oauth_codes (
  hash text primary key, grant_id uuid not null references oauth_grants(id) on delete cascade,
  request_id text not null references oauth_requests(id) on delete cascade,
  expires_at timestamptz not null, used boolean not null default false
);
create table oauth_tokens (
  id uuid primary key, grant_id uuid not null references oauth_grants(id) on delete cascade,
  access_hash text not null unique, refresh_hash text not null unique,
  expires_at timestamptz not null, refresh_expires_at timestamptz not null,
  refresh_used boolean not null default false
);
