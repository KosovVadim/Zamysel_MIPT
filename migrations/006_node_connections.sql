-- Сигналы не изменяют версию профиля, журнал, индекс поиска или счётчик непрочитанного.
-- Храним только последний сигнал участника для каждого типа исполнителя.
create table node_connections (
  node_id uuid not null references objects(id) on delete cascade,
  member_id uuid not null references memberships(id) on delete cascade,
  kind text not null check (kind in ('worker', 'nano')),
  state text not null check (state in ('idle', 'busy', 'error', 'stopped')),
  seen_at timestamptz not null default now(),
  primary key (node_id, member_id, kind)
);
