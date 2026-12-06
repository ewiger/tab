-- Development data for a local TabHub. Never applied to a hosted project.
--
-- Two people, both with the password `password`:
--   ada@example.test    owner of the organisation `tab`
--   grace@example.test  in no organisation, to check that she sees nothing

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values
  ('00000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'ada@example.test',
   extensions.crypt('password', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{"name":"ada"}', now(), now(),
   '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '22222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'grace@example.test',
   extensions.crypt('password', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{"name":"grace"}', now(), now(),
   '', '', '', '');

insert into auth.identities (
  id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
) values
  (gen_random_uuid(), '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
   '{"sub":"11111111-1111-1111-1111-111111111111","email":"ada@example.test"}', 'email', now(), now(), now()),
  (gen_random_uuid(), '22222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222',
   '{"sub":"22222222-2222-2222-2222-222222222222","email":"grace@example.test"}', 'email', now(), now(), now());

insert into public.organizations (id, slug, name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'tab', 'Tab');

insert into public.organization_members (organization_id, profile_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'owner');

insert into public.projects (id, organization_id, slug, name, git_remote, vault_path) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
   'tab', 'Tab', 'https://github.com/ewiger/tab.git', 'doc');

insert into public.tab_members (project_id, kind, profile_id, agent_name, role) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'person', '11111111-1111-1111-1111-111111111111', null, 'maintainer'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'agent', null, 'architect', 'contributor'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'agent', null, 'reviewer', 'reader');
