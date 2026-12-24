-- Cupel 2.9.15: where Cupel needs Secure systems tasks. The submission form shows a level beside each security property and each kind of
-- system: high (the pool is thin), more (room for more) or well (well stocked). A kind of system's level belongs to a property, because the
-- pool is counted per pair; a pair Cupel has not set shows no level. Signed-in accounts see them; Cupel sets them in Admin -> Secure systems.
alter table app.task_settings add column if not exists secure_needs jsonb not null default
  '{"domains": {"memory-safety": "high", "concurrency": "more", "confidentiality": "more", "confinement": "more", "availability": "more", "auth-crypto-misuse": "more", "injection": "more", "protocol-misuse": "more"},
    "fields": {"availability": {"parsers-and-codecs": "high", "storage-engines": "more", "protocol-stacks": "well", "interpreters-and-vms": "high", "allocators-and-schedulers": "more", "sandboxed-runtimes": "more",
      "filesystems": "high", "device-drivers": "high", "other-general-purpose": "more"}}}'::jsonb;
alter table app.task_settings drop constraint if exists task_settings_secure_needs;
alter table app.task_settings add constraint task_settings_secure_needs check (jsonb_typeof(secure_needs -> 'domains') = 'object' and jsonb_typeof(secure_needs -> 'fields') = 'object');

create or replace function app.secure_needs() returns jsonb language sql stable security definer set search_path = app as $$
  select secure_needs from app.task_settings where id
$$;

create or replace function app.set_secure_needs(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  if jsonb_typeof(p -> 'domains') is distinct from 'object' or jsonb_typeof(p -> 'fields') is distinct from 'object' then raise exception 'give the levels per property and per kind of system'; end if;
  if exists (select 1 from jsonb_each_text(p -> 'domains') x where x.value not in ('high', 'more', 'well'))
     or exists (select 1 from jsonb_each(p -> 'fields') f, jsonb_each_text(f.value) x where x.value not in ('high', 'more', 'well')) then
    raise exception 'a level is high, more or well';
  end if;
  update app.task_settings set secure_needs = jsonb_build_object('domains', p -> 'domains', 'fields', p -> 'fields'), updated_at = now() where id;
  perform app.log('secure.needs', 'task_settings', 'secure', p);
  return app.secure_needs();
end $$;

revoke execute on function app.secure_needs(), app.set_secure_needs(jsonb) from public;
grant execute on function app.secure_needs(), app.set_secure_needs(jsonb) to authenticated;
