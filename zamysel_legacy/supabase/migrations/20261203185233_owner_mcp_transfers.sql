create or replace function public.zamysel_authorize_transfer(p_hash text,p_ticket uuid,p_method text)
returns table(object_key text,size integer,mime text,direction text)
language sql security definer set search_path=public,pg_temp as $$
 select t.object_key,t.size,t.mime,t.direction from z_transfers t join z_credentials c on c.id=t.credential_id
 where t.id=p_ticket and not c.revoked and c.project_id=t.project_id and t.expires_at>now()
 and (c.token_hash=p_hash or exists(
  select 1 from z_oauth_tokens ot join z_oauth_grants g on g.id=ot.grant_id
  join z_credentials owner on owner.id=g.owner_id
  join z_web_access a on a.owner_id=g.owner_id and a.credential_id=g.credential_id
  where ot.access_hash=p_hash and ot.expires_at>now() and not g.revoked and not owner.revoked and (g.credential_id=c.id or (g.credential_id=owner.id and owner.role='bootstrap'
   and exists(select 1 from z_web_access project_access where project_access.owner_id=owner.id and project_access.credential_id=c.id)))
 ))
 and ((p_method='PUT' and t.direction='upload' and c.role='admin' and not t.committed)
 or(p_method='GET' and t.direction='download' and exists(select 1 from z_files f where f.project_id=t.project_id and f.path=t.path and not f.deleted and f.object_key=t.object_key and f.version=t.expected_version)));
$$;
