-- Run once in the Supabase SQL Editor or with the Supabase CLI.
create table public.mc_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  is_admin boolean not null default false
);
create table public.mc_servers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  ssh jsonb not null,
  sftp jsonb
);
create table public.mc_access (
  user_id uuid not null references public.mc_profiles(id) on delete cascade,
  server_id uuid not null references public.mc_servers(id) on delete cascade,
  files boolean not null default false,
  primary key (user_id, server_id)
);
create table public.mc_preferences (
  user_id uuid not null references public.mc_profiles(id) on delete cascade,
  server_id uuid not null references public.mc_servers(id) on delete cascade,
  saved boolean not null default false,
  favorite boolean not null default false,
  primary key (user_id, server_id),
  check (not favorite or saved)
);
alter table public.mc_profiles enable row level security;
alter table public.mc_servers enable row level security;
alter table public.mc_access enable row level security;
alter table public.mc_preferences enable row level security;

-- Only the trusted API writes these tables. SSH configuration is never exposed.
revoke all on public.mc_profiles, public.mc_servers, public.mc_access, public.mc_preferences from anon, authenticated;
grant select on public.mc_profiles, public.mc_preferences to authenticated;
grant all on public.mc_profiles, public.mc_servers, public.mc_access, public.mc_preferences to service_role;
create policy profile_self on public.mc_profiles for select to authenticated using (id = (select auth.uid()));
create policy preferences_self on public.mc_preferences for select to authenticated using (user_id = (select auth.uid()));

create function public.mc_create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.mc_profiles(id, email) values (new.id, coalesce(new.email, ''));
  return new;
end;
$$;
revoke all on function public.mc_create_profile() from public, anon, authenticated;
create trigger mc_on_auth_user_created after insert on auth.users
for each row execute function public.mc_create_profile();
-- Include accounts that existed before this migration.
insert into public.mc_profiles(id, email)
select id, coalesce(email, '') from auth.users on conflict (id) do nothing;

-- Replace grants atomically, removing preferences for revoked servers.
create function public.mc_set_access(p_user uuid, p_servers uuid[], p_files uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.mc_profiles where id = p_user and not is_admin)
     or not coalesce(p_files <@ p_servers, false)
  then raise exception 'Invalid access'; end if;
  delete from public.mc_access where user_id = p_user;
  insert into public.mc_access(user_id, server_id, files)
    select p_user, s, s = any(p_files) from (select distinct unnest(p_servers) as s) ids;
  delete from public.mc_preferences where user_id = p_user and not (server_id = any(p_servers));
end;
$$;
revoke all on function public.mc_set_access(uuid,uuid[],uuid[]) from public, anon, authenticated;
grant execute on function public.mc_set_access(uuid,uuid[],uuid[]) to service_role;
