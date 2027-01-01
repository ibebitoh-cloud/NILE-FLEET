-- Security hardening from the 2027-01-01 audit. Safe to run more than once.
--
-- 20261011120000_fix_profile_escalation_and_system_wipe.sql was merged but never
-- run on production, so there a MANAGER can still make themselves (or anyone) an
-- ADMIN, and can edit or suspend the real admins. Section 1 repeats only its
-- profile part, so this file does not depend on redeploying system-wipe.

-- 1. Who may change which profile fields -------------------------------------
-- The old trigger let managers through unchecked and compared a column that no
-- longer exists (wipe_password), which broke profile edits for everyone else.
alter table public.profiles add column if not exists is_service_account boolean not null default false;

drop trigger if exists protect_profile_authorization_fields on public.profiles;
drop function if exists public.protect_profile_authorization_fields();

create or replace function public.protect_profile_identity_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
begin
  -- Server-side calls (service role, migrations, SQL editor) are trusted.
  if caller is null then
    return new;
  end if;

  if private.is_admin() then
    -- Admins cannot demote or suspend themselves and leave nobody in charge.
    if old.id = caller then
      new.role := old.role;
      new.revoked := old.revoked;
    end if;
    return new;
  end if;

  if private.is_admin_or_manager() then
    if old.id = caller then
      new.role := old.role;
      new.revoked := old.revoked;
      new.allowed_screens := old.allowed_screens;
      new.permissions := old.permissions;
      new.is_service_account := old.is_service_account;
      return new;
    end if;
    if old.role in ('ADMIN'::public.user_role, 'MANAGER'::public.user_role) then
      raise exception 'Managers cannot modify administrator or manager accounts'
        using errcode = '42501';
    end if;
    if new.role not in ('CUSTOMER'::public.user_role, 'VIEWER'::public.user_role, 'GATE_OPERATOR'::public.user_role) then
      raise exception 'Managers may only assign CUSTOMER, VIEWER, or GATE_OPERATOR roles'
        using errcode = '42501';
    end if;
    new.is_service_account := old.is_service_account;
    return new;
  end if;

  -- Everyone else only reaches their own row (RLS); lock privileged fields.
  new.role := old.role;
  new.revoked := old.revoked;
  new.email := old.email;
  new.allowed_screens := old.allowed_screens;
  new.permissions := old.permissions;
  new.assigned_ports := old.assigned_ports;
  new.company_name := old.company_name;
  new.company_name_ar := old.company_name_ar;
  new.past_outstanding_amount := old.past_outstanding_amount;
  new.is_eta_verified := old.is_eta_verified;
  new.mfa_enabled := old.mfa_enabled;
  new.taxpayer_id := old.taxpayer_id;
  new.invoice_settings := old.invoice_settings;
  new.signature_url := old.signature_url;
  new.is_service_account := old.is_service_account;
  return new;
end;
$$;

revoke all on function public.protect_profile_identity_fields() from public, anon, authenticated;
drop trigger if exists protect_profile_identity_fields on public.profiles;
create trigger protect_profile_identity_fields
before update on public.profiles
for each row execute function public.protect_profile_identity_fields();

-- 2. A suspended account reaches nothing -------------------------------------
-- "KILL Access" was checked in most rules but not all: a suspended customer with
-- an open session could still read operations, invoices and payments and edit
-- reservations. One restrictive rule per table is ANDed with the existing ones.
-- Transport-only logins have no profile row and are not affected.
create or replace function private.account_not_revoked()
returns boolean
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select (select auth.uid()) is not null and not exists (
    select 1 from public.profiles p where p.id = (select auth.uid()) and p.revoked
  );
$$;

-- Staff = any active non-customer profile, or a Transport login.
create or replace function private.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select private.account_not_revoked() and (
    exists (select 1 from public.profiles p
             where p.id = (select auth.uid()) and p.role <> 'CUSTOMER'::public.user_role)
    or private.transport_role() is not null
  );
$$;

revoke all on function private.account_not_revoked() from public, anon;
revoke all on function private.is_staff() from public, anon;
grant execute on function private.account_not_revoked() to authenticated;
grant execute on function private.is_staff() to authenticated;

do $$
declare t text;
begin
  -- profiles is left out so the app can still read "you are suspended".
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname <> 'profiles'
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "suspended accounts blocked" on public.%I', t);
    execute format('create policy "suspended accounts blocked" on public.%I as restrictive for all to authenticated
      using ((select private.account_not_revoked())) with check ((select private.account_not_revoked()))', t);
  end loop;

  -- 3. Internal lists that any customer login could read (other customers' names,
  --    DALI's internal notes, genset swap history) are for staff only.
  foreach t in array array['dali_customer_aliases', 'dali_knowledge', 'genset_replacements'] loop
    execute format('drop policy if exists "staff only" on public.%I', t);
    execute format('create policy "staff only" on public.%I as restrictive for all to authenticated
      using ((select private.is_staff())) with check ((select private.is_staff()))', t);
  end loop;
end $$;

-- 4. Customers cannot approve their own reservations -------------------------
-- They could send status = APPROVED directly to the database API.
create or replace function public.guard_reservation_status()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or private.is_admin_or_manager() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.status := 'PENDING';
  elsif old.status <> 'PENDING' then
    raise exception 'Only pending reservations can be changed' using errcode = '42501';
  elsif new.status not in ('PENDING', 'CANCELLED') then
    raise exception 'Only staff can approve reservations' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_reservation_status() from public, anon, authenticated;
drop trigger if exists guard_reservation_status on public.reservations;
create trigger guard_reservation_status before insert or update on public.reservations
for each row execute function public.guard_reservation_status();

-- 5. The activity log records who really acted, and when ---------------------
-- Name and time came from the browser, so anyone signed in could write entries
-- in someone else's name.
create or replace function public.stamp_audit_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null then
    new."user" := coalesce(
      (select p.name from public.profiles p where p.id = (select auth.uid())),
      (select u.email from auth.users u where u.id = (select auth.uid())),
      'Unknown');
    new."timestamp" := now();
  end if;
  return new;
end;
$$;
revoke all on function public.stamp_audit_log() from public, anon, authenticated;
drop trigger if exists stamp_audit_log on public.audit_log;
create trigger stamp_audit_log before insert on public.audit_log
for each row execute function public.stamp_audit_log();
