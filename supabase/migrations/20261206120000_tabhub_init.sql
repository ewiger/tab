-- TabHub: profiles, organisations, projects and their tabs.
--
-- The tabhub server is the only client of these tables. Row-level security
-- is enabled on every table anyway, so that a leaked anonymous key reads
-- nothing, and a signed-in person reads only what they belong to.
-- Specified in doc/proposals/TAB-0009/index.hmd.

create type public.org_role as enum ('owner', 'admin', 'member');
create type public.member_kind as enum ('person', 'agent');
create type public.tab_role as enum ('maintainer', 'contributor', 'reader');

-- A slug names a URL, as GitHub's organisation and repository names do.
create domain public.slug as text
  check (value ~ '^[a-z0-9][a-z0-9-]{0,38}$');

-- A person's TabHub profile, one per Supabase user.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  -- The name the person writes feedback as.
  name text not null check (length(name) between 1 and 64),
  created_at timestamptz not null default now()
);

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  slug public.slug not null unique,
  name text not null check (length(name) between 1 and 100),
  created_at timestamptz not null default now()
);

create table public.organization_members (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  role public.org_role not null default 'member',
  created_at timestamptz not null default now(),
  primary key (organization_id, profile_id)
);

create index organization_members_profile on public.organization_members (profile_id);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  slug public.slug not null,
  name text not null check (length(name) between 1 and 100),
  -- The Git remote the project's repository lives at. TabHub does not host
  -- the repository in this version.
  git_remote text,
  -- Where the vault sits in the repository: the root or `doc`.
  vault_path text not null default '.',
  created_at timestamptz not null default now(),
  unique (organization_id, slug)
);

-- A project's tab: the people and the agents who work on it. An agent's
-- membership is independent of any runtime session.
create table public.tab_members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  kind public.member_kind not null,
  profile_id uuid references public.profiles (id) on delete cascade,
  agent_name text check (agent_name ~ '^[a-z][a-z0-9-]{0,38}$'),
  role public.tab_role not null default 'contributor',
  created_at timestamptz not null default now(),
  check (
    (kind = 'person' and profile_id is not null and agent_name is null)
    or (kind = 'agent' and agent_name is not null and profile_id is null)
  ),
  unique (project_id, profile_id),
  unique (project_id, agent_name)
);

-- A token an agent presents to act as its membership in one project. Only
-- the SHA-256 hash of the token is kept.
create table public.agent_tokens (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.tab_members (id) on delete cascade,
  token_hash bytea not null unique check (length(token_hash) = 32),
  label text not null default '' check (length(label) <= 100),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

-- Only an agent's membership may hold a token.
create function public.agent_token_member_is_agent() returns trigger
language plpgsql as $$
begin
  if not exists (
    select 1 from public.tab_members m where m.id = new.member_id and m.kind = 'agent'
  ) then
    raise exception 'an agent token belongs to an agent''s membership'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger agent_tokens_member_is_agent
  before insert or update of member_id on public.agent_tokens
  for each row execute function public.agent_token_member_is_agent();

-- An organisation keeps at least one owner. Deleting the organisation itself
-- removes its members by cascade, after the organisation row is gone, and is
-- allowed.
create function public.keep_an_owner() returns trigger
language plpgsql as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from public.organizations o where o.id = old.organization_id)
     and not exists (
       select 1 from public.organization_members m
       where m.organization_id = old.organization_id
         and m.role = 'owner'
         and m.profile_id <> old.profile_id
     )
  then
    raise exception 'an organisation keeps at least one owner'
      using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger organization_members_keep_an_owner
  before update or delete on public.organization_members
  for each row execute function public.keep_an_owner();

-- A profile is created at a person's first sign-in, named after their GitHub
-- login, the name they gave, or their email address, in that order.
create function public.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name)
  values (
    new.id,
    left(coalesce(
      nullif(new.raw_user_meta_data ->> 'user_name', ''),
      nullif(new.raw_user_meta_data ->> 'name', ''),
      split_part(coalesce(new.email, 'person'), '@', 1)
    ), 64)
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile();

-- Row-level security.

-- Whether the signed-in person belongs to an organisation. Security definer,
-- so that the policies on organization_members can use it without recursion.
create function public.is_org_member(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = org and m.profile_id = (select auth.uid())
  );
$$;

revoke all on function public.is_org_member(uuid) from public, anon;
grant execute on function public.is_org_member(uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.projects enable row level security;
alter table public.tab_members enable row level security;
alter table public.agent_tokens enable row level security;

revoke all on all tables in schema public from anon;

create policy "a person reads their own profile"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()));

create policy "a member reads their organisations"
  on public.organizations for select to authenticated
  using (public.is_org_member(id));

create policy "a member reads their organisations' members"
  on public.organization_members for select to authenticated
  using (public.is_org_member(organization_id));

create policy "a member reads their organisations' projects"
  on public.projects for select to authenticated
  using (public.is_org_member(organization_id));

create policy "a member reads the tabs of their organisations' projects"
  on public.tab_members for select to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = project_id and public.is_org_member(p.organization_id)
    )
  );

-- agent_tokens has no policy: no one reads it but the server.
