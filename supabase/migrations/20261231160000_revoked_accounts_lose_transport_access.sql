-- "KILL Access" sets profiles.revoked, but transport_role() then fell through to
-- transport_users, so a revoked person with a Transport role kept that access.
-- A revoked profile now means no Transport role. Everything else is unchanged.
create or replace function private.transport_role()
returns text
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select case
    when exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.revoked) then null
    else coalesce(
      (select case when p.role in ('ADMIN'::public.user_role, 'MANAGER'::public.user_role) then 'ADMIN' end
         from public.profiles p
        where p.id = (select auth.uid())),
      (select tu.role from public.transport_users tu where tu.user_id = (select auth.uid()))
    )
  end;
$$;
