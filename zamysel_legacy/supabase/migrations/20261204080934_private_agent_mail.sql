-- Project-local mail. Never copy mail into the shared change feed.
create unique index if not exists z_credentials_project_member on public.z_credentials(project_id,id);
create table if not exists public.z_agent_mail (
  id uuid primary key,
  project_id uuid not null references public.z_projects(id),
  sender_id uuid not null,
  recipient_id uuid not null,
  request_id uuid,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default clock_timestamp(),
  check (sender_id <> recipient_id),
  foreign key (project_id,sender_id) references public.z_credentials(project_id,id),
  foreign key (project_id,recipient_id) references public.z_credentials(project_id,id),
  unique (project_id,sender_id,request_id)
);
create index if not exists z_agent_mail_inbox on public.z_agent_mail(project_id,recipient_id,created_at desc,id desc);
create index if not exists z_agent_mail_outbox on public.z_agent_mail(project_id,sender_id,created_at desc,id desc);
alter table public.z_agent_mail enable row level security;
revoke all on public.z_agent_mail from public;
do $$ begin
  if exists(select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on public.z_agent_mail from anon,authenticated';
    execute 'grant select,insert on public.z_agent_mail to service_role';
  end if;
end $$;
