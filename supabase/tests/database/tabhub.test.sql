-- TabHub's schema: row-level security and its guards, against the seed.
-- Run with `supabase test db`.

begin;
select plan(9);

-- Grace is not in `tab`, the seeded organisation Ada owns.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select is((select count(*) from public.organizations
  where id = 'aaaaaaaa-0000-0000-0000-000000000001')::int, 0,
  'a person outside an organisation reads none of it');
select is((select count(*) from public.projects
  where organization_id = 'aaaaaaaa-0000-0000-0000-000000000001')::int, 0,
  'nor its projects');
select is((select count(*) from public.tab_members
  where project_id = 'bbbbbbbb-0000-0000-0000-000000000001')::int, 0,
  'nor its tabs');
select is((select count(*) from public.agent_tokens)::int, 0,
  'no one reads agent tokens');

-- Ada owns `tab`.
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select is((select count(*) from public.projects
  where organization_id = 'aaaaaaaa-0000-0000-0000-000000000001')::int, 1,
  'a member reads their organisation''s projects');

reset role;

set local role anon;
select throws_ok('select count(*) from public.organizations', '42501', null,
  'the anonymous key reads nothing');
reset role;

select throws_ok(
  $$delete from public.organization_members
    where organization_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
  '23514', 'an organisation keeps at least one owner',
  'the last owner cannot be removed');

select throws_ok(
  $$insert into public.agent_tokens (member_id, token_hash)
    select id, decode(repeat('ab', 32), 'hex') from public.tab_members
    where kind = 'person' limit 1$$,
  '23514', 'an agent token belongs to an agent''s membership',
  'a person''s membership holds no agent token');

select lives_ok(
  $$delete from public.organizations where slug = 'tab'$$,
  'deleting a whole organisation is allowed');

select * from finish();
rollback;
