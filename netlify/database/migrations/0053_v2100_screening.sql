-- Cupel 2.10: screening questions. A new person answers a few questions once, right after their first sign-in, and Cupel then opens; nobody waits
-- for an approval. The owner reads the answers in Admin, and edits the questions there. Accounts made before this release are not asked, nor is
-- Cupel's team. The first question (what brings you to Cupel) is fixed, because the expert questions are asked only of people who come to work.
-- An answer is stored with the question as it was asked, so a later edit never changes what an old answer means.

create table if not exists app.screening_questions (
  id uuid primary key default gen_random_uuid(),
  key text unique,                                     -- 'purpose' for the fixed first question
  position int not null default 100,
  kind text not null check (kind in ('choice', 'multi', 'short', 'long', 'link')),
  label text not null check (length(label) between 3 and 300),
  help text not null default '' check (length(help) <= 400),
  options text[] not null default '{}',
  required boolean not null default true,
  audience text not null default 'experts' check (audience in ('everyone', 'experts')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind not in ('choice', 'multi') or cardinality(options) between 2 and 20)
);
create table if not exists app.screening_answers (
  user_id uuid primary key references app.profiles(id) on delete cascade,
  purpose text not null check (purpose in ('work', 'hire', 'both')),
  answers jsonb not null default '[]',                 -- [{id, label, kind, value}], as asked
  submitted_at timestamptz not null default now(),
  read_at timestamptz,
  read_by uuid references app.profiles(id)
);
create index if not exists screening_answers_unread on app.screening_answers(submitted_at desc) where read_at is null;
alter table app.screening_questions enable row level security;
alter table app.screening_answers enable row level security;
revoke all on app.screening_questions, app.screening_answers from public, anon, authenticated;
grant all on app.screening_questions, app.screening_answers to service_role;

alter table app.task_settings add column if not exists screening_on boolean not null default false;
alter table app.task_settings add column if not exists screening_from timestamptz not null default now();   -- only accounts made since are asked
-- on from the start where Cupel already has people; a new, empty database starts with it off, and the owner switches it on in Admin
update app.task_settings set screening_on = true where id and exists (select 1 from app.profiles);

insert into app.screening_questions (key, position, kind, label, help, options, required, audience) values
  ('purpose', 0, 'choice', 'What brings you to Cupel?', '', array['To do paid work as an expert', 'To get work done for my business', 'Both'], true, 'everyone')
on conflict (key) do nothing;
insert into app.screening_questions (position, kind, label, help, options, required, audience)
select * from (values
  (10, 'short', 'Which country do you live in?', 'Cupel pays by M-PESA or PayPal, so it helps to know where you are.', '{}'::text[], true, 'experts'),
  (20, 'choice', 'What do you do now?', '', array['Student', 'Researcher or academic', 'Employed in industry', 'Freelancer or contractor', 'Between jobs', 'Something else'], true, 'experts'),
  (30, 'choice', 'How many years have you worked or studied in your main field?', '', array['Less than 1', '1 to 3', '4 to 7', '8 or more'], true, 'experts'),
  (40, 'multi', 'Which work interests you most?', 'Pick as many as you like.', array['Science tasks', 'Secure systems tasks in C or C++', 'Expert work in my field', 'Reviewing other people''s work'], true, 'experts'),
  (50, 'choice', 'How many hours a week could you give?', '', array['Up to 5', '5 to 15', '15 to 30', 'More than 30'], true, 'experts'),
  (60, 'long', 'Describe one hard problem you solved in your field.', 'Three to five sentences: what made it hard, and what you did. Leave out anything confidential.', '{}'::text[], true, 'experts'),
  (70, 'link', 'A link to your work', 'GitHub, LinkedIn, Google Scholar or a portfolio.', '{}'::text[], false, 'experts'),
  (80, 'short', 'How did you hear about Cupel?', '', '{}'::text[], false, 'everyone')) v(position, kind, label, help, options, required, audience)
where not exists (select 1 from app.screening_questions where key is null);

-- does this person still have to answer?
create or replace function app.screening_due(p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select s.screening_on and p.created_at >= s.screening_from
      and not exists (select 1 from app.screening_answers a where a.user_id = p.id)
      and not exists (select 1 from app.platform_roles r where r.user_id = p.id)
    from app.profiles p, app.task_settings s where p.id = p_user and s.id), false)
$$;

create or replace function app.screening_question_json(q app.screening_questions) returns jsonb language sql stable as $$
  select jsonb_build_object('id', q.id, 'key', q.key, 'kind', q.kind, 'label', q.label, 'help', q.help, 'options', to_jsonb(q.options), 'required', q.required, 'audience', q.audience, 'active', q.active, 'position', q.position)
$$;

create or replace function app.my_screening() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('due', app.screening_due(app.uid()),
    'questions', (select coalesce(jsonb_agg(app.screening_question_json(q) order by q.position, q.created_at), '[]'::jsonb) from app.screening_questions q where q.active))
$$;

-- p: {question id: text, or a list of texts for a "pick many" question}
create or replace function app.submit_screening(p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); q app.screening_questions; val jsonb; txt text; items text[]; purpose text; done jsonb := '[]'::jsonb;
begin
  if me is null then raise exception 'sign in required'; end if;
  if exists (select 1 from app.screening_answers where user_id = me) then raise exception 'you already answered these questions'; end if;
  if not app.screening_due(me) then raise exception 'there is nothing to answer'; end if;
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'answer the questions first'; end if;
  for q in select * from app.screening_questions where active order by position, created_at loop
    if q.audience = 'experts' and purpose = 'hire' then continue; end if;
    val := p -> q.id::text;
    if q.kind = 'multi' then
      if val is not null and jsonb_typeof(val) not in ('array', 'null') then raise exception '"%": choose from the list', q.label; end if;
      items := case when jsonb_typeof(val) = 'array' then array(select distinct x from jsonb_array_elements_text(val) x) else '{}' end;
      if exists (select 1 from unnest(items) x where not (x = any(q.options))) then raise exception '"%": choose from the list', q.label; end if;
      if q.required and cardinality(items) = 0 then raise exception 'Please answer "%"', q.label; end if;
      if cardinality(items) > 0 then done := done || jsonb_build_object('id', q.id, 'label', q.label, 'kind', q.kind, 'value', (select jsonb_agg(o) from unnest(q.options) o where o = any(items))); end if;
      continue;
    end if;
    if val is not null and jsonb_typeof(val) not in ('string', 'null') then raise exception '"%": write a text', q.label; end if;
    txt := btrim(coalesce(p ->> q.id::text, ''));
    if txt = '' then
      if q.required then raise exception 'Please answer "%"', q.label; end if;
      continue;
    end if;
    if q.kind = 'choice' and not (txt = any(q.options)) then raise exception '"%": choose from the list', q.label; end if;
    if q.kind = 'short' and length(txt) > 300 then raise exception '"%": keep it under 300 characters', q.label; end if;
    if q.kind = 'long' and length(txt) > 4000 then raise exception '"%": keep it under 4,000 characters', q.label; end if;
    if q.kind = 'long' and q.required and length(txt) < 80 then raise exception '"%": tell us a little more (at least 80 characters)', q.label; end if;
    if q.kind = 'link' and (length(txt) not between 11 and 500 or txt !~* '^https?://[^\s<>"]+$') then raise exception '"%": paste a full link, starting with https://', q.label; end if;
    if q.key = 'purpose' then purpose := case array_position(q.options, txt) when 2 then 'hire' when 3 then 'both' else 'work' end; end if;
    done := done || jsonb_build_object('id', q.id, 'label', q.label, 'kind', q.kind, 'value', txt);
  end loop;
  insert into app.screening_answers(user_id, purpose, answers) values (me, coalesce(purpose, 'work'), done);
  perform app.log('screening.submit', 'profile', me::text, jsonb_build_object('purpose', coalesce(purpose, 'work')));
  return jsonb_build_object('ok', true, 'purpose', coalesce(purpose, 'work'));
end $$;

-- ---------- the owner's side ----------
create or replace function app.admin_screening() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object('on', (select screening_on from app.task_settings where id), 'from', (select screening_from from app.task_settings where id),
    'unread', (select count(*) from app.screening_answers where read_at is null),
    'waiting', (select count(*) from app.profiles p where app.screening_due(p.id)),
    'questions', (select coalesce(jsonb_agg(app.screening_question_json(q) order by q.position, q.created_at), '[]'::jsonb) from app.screening_questions q),
    'answers', (select coalesce(jsonb_agg(jsonb_build_object('user_id', a.user_id, 'name', a.full_name, 'email', a.email, 'purpose', a.purpose, 'answers', a.answers, 'at', a.submitted_at, 'read', a.read_at is not null) order by a.read_at is not null, a.submitted_at desc), '[]'::jsonb)
                from (select s.*, p.full_name, p.email from app.screening_answers s join app.profiles p on p.id = s.user_id order by s.read_at is not null, s.submitted_at desc limit 200) a));
end $$;

create or replace function app.set_screening(p_on boolean) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change this'; end if;
  -- switched on again: people who joined while it was off are not asked
  update app.task_settings set screening_from = case when p_on and not screening_on then now() else screening_from end, screening_on = coalesce(p_on, false) where id;
  perform app.log('screening.settings', 'task_settings', 'screening', jsonb_build_object('on', coalesce(p_on, false)));
  return app.admin_screening();
end $$;

create or replace function app.save_screening_question(p_id uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = app as $$
declare q app.screening_questions; k text := p ->> 'kind'; l text := btrim(coalesce(p ->> 'label', '')); o text[];
begin
  if not app.is_admin() then raise exception 'only an administrator can change the questions'; end if;
  o := array(select btrim(x) from jsonb_array_elements_text(case when jsonb_typeof(p -> 'options') = 'array' then p -> 'options' else '[]'::jsonb end) with ordinality t(x, n) where btrim(x) <> '' order by n);
  if length(l) not between 3 and 300 then raise exception 'write the question (3 to 300 characters)'; end if;
  if (select count(distinct x) from unnest(o) x) <> cardinality(o) then raise exception 'two choices are the same'; end if;
  if p_id is not null then
    select * into q from app.screening_questions where id = p_id for update;
    if q.id is null then raise exception 'question not found'; end if;
  end if;
  if q.key = 'purpose' then
    if cardinality(o) <> 3 then raise exception 'the first question keeps its three choices, in order: expert, business, both'; end if;
    update app.screening_questions set label = l, help = left(coalesce(p ->> 'help', ''), 400), options = o, updated_at = now() where id = p_id;
  else
    if coalesce(k, '') not in ('choice', 'multi', 'short', 'long', 'link') then raise exception 'choose the kind of answer'; end if;
    if k in ('choice', 'multi') and cardinality(o) not between 2 and 20 then raise exception 'write 2 to 20 choices, one per line'; end if;
    if coalesce(p ->> 'audience', 'experts') not in ('everyone', 'experts') then raise exception 'choose who is asked'; end if;
    if p_id is null then
      if (select count(*) from app.screening_questions) >= 30 then raise exception 'at most 30 questions'; end if;
      insert into app.screening_questions(position, kind, label, help, options, required, audience, active)
      values ((select coalesce(max(position), 0) + 10 from app.screening_questions), k, l, left(coalesce(p ->> 'help', ''), 400), case when k in ('choice', 'multi') then o else '{}' end,
        coalesce((p ->> 'required')::boolean, true), coalesce(p ->> 'audience', 'experts'), coalesce((p ->> 'active')::boolean, true)) returning * into q;
    else
      update app.screening_questions set kind = k, label = l, help = left(coalesce(p ->> 'help', ''), 400), options = case when k in ('choice', 'multi') then o else '{}' end,
        required = coalesce((p ->> 'required')::boolean, true), audience = coalesce(p ->> 'audience', 'experts'), active = coalesce((p ->> 'active')::boolean, true), updated_at = now() where id = p_id;
    end if;
  end if;
  perform app.log('screening.question', 'screening_question', coalesce(p_id, q.id)::text, jsonb_build_object('question', l, 'change', case when p_id is null then 'added' else 'edited' end));
  return app.admin_screening();
end $$;

create or replace function app.remove_screening_question(p_id uuid) returns jsonb language plpgsql security definer set search_path = app as $$
declare q app.screening_questions;
begin
  if not app.is_admin() then raise exception 'only an administrator can change the questions'; end if;
  select * into q from app.screening_questions where id = p_id;
  if q.id is null then raise exception 'question not found'; end if;
  if q.key is not null then raise exception 'the first question stays: the others depend on it'; end if;
  delete from app.screening_questions where id = p_id;   -- answers keep their own copy of the question
  perform app.log('screening.question', 'screening_question', p_id::text, jsonb_build_object('question', q.label, 'change', 'removed'));
  return app.admin_screening();
end $$;

create or replace function app.move_screening_question(p_id uuid, p_up boolean) returns jsonb language plpgsql security definer set search_path = app as $$
declare q app.screening_questions; o app.screening_questions;
begin
  if not app.is_admin() then raise exception 'only an administrator can change the questions'; end if;
  -- positions are renumbered first, so two questions never share one
  update app.screening_questions x set position = n.r * 10 from (select id, row_number() over (order by position, created_at, id) as r from app.screening_questions where key is null) n where n.id = x.id;
  select * into q from app.screening_questions where id = p_id;
  if q.id is null or q.key is not null then raise exception 'this question cannot be moved'; end if;
  select * into o from app.screening_questions where key is null and case when p_up then position < q.position else position > q.position end
    order by case when p_up then -position else position end limit 1;
  if o.id is not null then
    update app.screening_questions set position = o.position where id = q.id; update app.screening_questions set position = q.position where id = o.id;
  end if;
  return app.admin_screening();
end $$;

create or replace function app.read_screening(p_user uuid) returns jsonb language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can do this'; end if;
  update app.screening_answers set read_at = coalesce(read_at, now()), read_by = coalesce(read_by, app.uid()) where user_id = p_user;
  if not found then raise exception 'no answers from this person'; end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function app.screening_due(uuid), app.screening_question_json(app.screening_questions), app.my_screening(), app.submit_screening(jsonb), app.admin_screening(), app.set_screening(boolean),
  app.save_screening_question(uuid, jsonb), app.remove_screening_question(uuid), app.move_screening_question(uuid, boolean), app.read_screening(uuid) from public, anon, authenticated;
grant execute on function app.my_screening(), app.submit_screening(jsonb), app.admin_screening(), app.set_screening(boolean), app.save_screening_question(uuid, jsonb),
  app.remove_screening_question(uuid), app.move_screening_question(uuid, boolean), app.read_screening(uuid) to authenticated;
