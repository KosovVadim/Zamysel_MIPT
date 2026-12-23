-- Supabase only; local mode applies core.sql and uses a separate local gateway.
insert into storage.buckets(id,name,public,file_size_limit)
values ('zamysel-private','zamysel-private',false,26214400)
on conflict(id) do update set public = false, file_size_limit = 26214400;
-- Intentionally no anon/authenticated storage.objects policies.
