-- Поручения остаются объектами task. Версии, связи, права и журнал у них общие с канбаном.
create table project_runs (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  source_id uuid not null references objects(id) on delete cascade,
  title text not null, brief text not null,
  created_by uuid not null references memberships(id) on delete cascade,
  created_at timestamptz not null default now(), cancelled_at timestamptz
);
create index project_runs_recent on project_runs(project_id, created_at desc, id desc);

create table run_tasks (
  run_id uuid not null references project_runs(id) on delete cascade,
  task_id uuid primary key references objects(id) on delete cascade,
  position integer not null, synthesis boolean not null,
  automatic boolean not null,
  attempts integer not null default 0,
  recoveries integer not null default 0,
  claimed_by uuid references memberships(id) on delete cascade,
  claim_version integer, lease_until timestamptz,
  unique (run_id, position)
);
create index run_tasks_leases on run_tasks(lease_until) where lease_until is not null;

-- Один и тот же барьер при чтении очереди, получении задания и записи результата.
create view run_steps as
  select s.*, r.project_id, r.source_id, r.cancelled_at,
    s.synthesis and exists (
      select 1 from run_tasks d join objects t on t.id=d.task_id
      where d.run_id=s.run_id and not d.synthesis
        and (t.deleted_at is not null or t.fields->>'status' is distinct from 'done'
          or btrim(coalesce(t.fields->>'result',''))='')
    ) as waiting
  from run_tasks s join project_runs r on r.id=s.run_id;
