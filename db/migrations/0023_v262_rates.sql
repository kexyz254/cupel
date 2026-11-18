-- Cupel 2.6.2: experts are paid $25 to $70 an hour on all paid work.
-- Every paid task carries an hourly rate, by level by default (Basic $25, Standard $35, Advanced $50, Expert $70) and adjustable by the
-- owner within $25 to $70; its pay is the rate times the estimated hours, to the dollar. Calibration tasks are no longer capped at $60;
-- the owner's monthly budget still caps what Cupel spends on them. Open and draft calibration tasks, and client drafts not yet quoted,
-- move to the new rates now; claimed work keeps the pay agreed when it was claimed, and client work already quoted keeps its pay.
-- The task terms move to tasks-2026-11d (the Pay clause), so workers accept them again before their next claim.

alter table app.paid_tasks add column if not exists rate_cents int check (rate_cents is null or rate_cents between 2500 and 7000);

create or replace function app.default_rate_cents(p_level text) returns int language sql immutable as $$
  select case p_level when 'basic' then 2500 when 'standard' then 3500 when 'advanced' then 5000 when 'expert' then 7000 else 3500 end $$;
create or replace function app.pay_for(p_rate int, p_minutes int) returns int language sql immutable as $$
  select ((round(p_rate * p_minutes / 60.0 / 100)) * 100)::int $$;

-- limits: a task can now pay up to $1,500 (20 hours at $70); calibration keeps its 7-day window
alter table app.paid_tasks drop constraint if exists paid_tasks_practice_limits;
alter table app.paid_tasks add constraint paid_tasks_practice_limits check (kind = 'project' or (hours_allowed <= 168 and project_id is null and not confidential));
alter table app.paid_tasks drop constraint if exists paid_tasks_pay_cents_check;
alter table app.paid_tasks add constraint paid_tasks_pay_cents_check check (pay_cents between 0 and 150000 and (kind = 'starter') = (pay_cents = 0));
alter table app.task_claims drop constraint if exists task_claims_pay_cents_check;
alter table app.task_claims add constraint task_claims_pay_cents_check check (pay_cents between 0 and 150000);

-- the rate travels with the task wherever it is shown
create or replace function app.task_json(t app.paid_tasks, full_detail boolean) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', t.id, 'code', t.code, 'title', t.title, 'summary', t.summary, 'domain_id', t.domain_id,
    'domain', (select name from app.domains where id = t.domain_id), 'also_open_to', t.also_open_to, 'pay_cents', t.pay_cents, 'rate_cents', t.rate_cents, 'level', t.level,
    'hours_allowed', t.hours_allowed, 'est_minutes', t.est_minutes, 'status', t.status, 'required_files', t.required_files, 'kind', t.kind, 'confidential', t.confidential,
    'starter', case when t.starter_name is null then null else jsonb_build_object('name', t.starter_name, 'size', t.starter_size) end)
  || case when full_detail then jsonb_build_object('instructions', t.instructions, 'context', t.context, 'requirements', t.requirements, 'examples', t.examples,
       'constraints', t.constraints, 'deliverable', t.deliverable, 'rubric', t.rubric) else '{}'::jsonb end
$$;

create or replace function app.task_public_stats() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('open', count(*) filter (where status = 'open' and kind <> 'starter'), 'min_pay_cents', min(pay_cents) filter (where status = 'open' and kind <> 'starter'),
    'max_pay_cents', max(pay_cents) filter (where status = 'open' and kind <> 'starter'), 'done', count(*) filter (where status = 'done'),
    'min_rate_cents', 2500, 'max_rate_cents', 7000,
    'starter_open', count(*) filter (where status = 'open' and kind = 'starter'),
    'fields', coalesce((select jsonb_agg(distinct d.name) from app.paid_tasks x join app.domains d on d.id = x.domain_id where x.status = 'open' and x.kind <> 'starter'), '[]'),
    'starter_fields', coalesce((select jsonb_agg(distinct d.name) from app.paid_tasks x join app.domains d on d.id = x.domain_id where x.status = 'open' and x.kind = 'starter'), '[]'))
  from app.paid_tasks
$$;

create or replace function app.save_paid_task(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; id_out uuid; k text := coalesce(p ->> 'kind', 'practice'); rate int := nullif(p ->> 'rate_cents', '')::int; est int := coalesce((p ->> 'est_minutes')::int, 60); pay int; rub jsonb := coalesce(p -> 'rubric', '[]'::jsonb); req jsonb := coalesce(p -> 'requirements', '[]'::jsonb); files text[]; also text[]; x jsonb; i int := 0;
begin
  if not app.is_admin() then raise exception 'only an administrator can edit tasks'; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'task fields must be an object'; end if;
  if jsonb_typeof(rub) <> 'array' or jsonb_array_length(rub) < 1 or jsonb_array_length(rub) > 12 then raise exception 'give 1 to 12 rubric criteria'; end if;
  for x in select * from jsonb_array_elements(rub) loop
    i := i + 1;
    if jsonb_typeof(x) <> 'object' or coalesce(length(trim(x ->> 'criterion')), 0) < 5 then raise exception 'rubric criterion % needs a description', i; end if;
    if x ? 'weight' and (jsonb_typeof(x -> 'weight') <> 'number' or (x ->> 'weight')::numeric not between 1 and 100) then raise exception 'rubric criterion % needs a weight from 1 to 100', i; end if;
  end loop;
  rub := (select jsonb_agg(jsonb_build_object('id', 'c' || n, 'criterion', left(trim(e ->> 'criterion'), 500), 'weight', coalesce((e ->> 'weight')::int, 10)) order by n) from jsonb_array_elements(rub) with ordinality as a(e, n));
  if jsonb_typeof(req) <> 'array' or jsonb_array_length(req) < 1 or jsonb_array_length(req) > 15 then raise exception 'give 1 to 15 requirements'; end if;
  i := 0;
  for x in select * from jsonb_array_elements(req) loop
    i := i + 1;
    if jsonb_typeof(x) <> 'string' or length(trim(x #>> '{}')) < 5 or length(x #>> '{}') > 600 then raise exception 'requirement % needs 5 to 600 characters', i; end if;
  end loop;
  req := (select jsonb_agg(jsonb_build_object('id', 'R' || n, 'text', trim(e #>> '{}')) order by n) from jsonb_array_elements(req) with ordinality as a(e, n));
  files := coalesce((select array_agg(left(trim(f), 200)) from jsonb_array_elements_text(coalesce(p -> 'required_files', '[]')) f where trim(f) <> ''), '{}');
  if array_length(files, 1) > 20 then raise exception 'list at most 20 required files'; end if;
  if exists (select 1 from unnest(files) f where f ~ '(^/|\.\.|\\)') then raise exception 'required file paths must be relative, without .. or backslashes'; end if;
  also := coalesce((select array_agg(trim(f)) from jsonb_array_elements_text(coalesce(p -> 'also_open_to', '[]')) f where trim(f) <> ''), '{}');
  if exists (select 1 from unnest(also) f where not exists (select 1 from app.domains d where d.id = f)) then raise exception 'unknown domain in also_open_to'; end if;
  if coalesce(p ->> 'kind', 'practice') not in ('practice', 'project', 'starter') then raise exception 'a task is calibration, client or starter work'; end if;
  if coalesce(p ->> 'kind', 'practice') = 'starter' and coalesce((p ->> 'hours_allowed')::int, 48) > 168 then raise exception 'starter tasks allow up to 7 days'; end if;
  if k = 'practice' and coalesce((p ->> 'hours_allowed')::int, 48) > 168 then raise exception 'calibration tasks allow up to 7 days; use client work for longer work'; end if;
  if p_id is not null then
    select * into t from app.paid_tasks where id = p_id for update;
    if t.id is null then raise exception 'task not found'; end if;
  end if;
  -- 2.6.2: paid work is priced by the hour, $25 to $70 by level; pay is the rate times the estimated hours, to the dollar
  if k = 'starter' then rate := null; pay := 0;
  elsif k = 'project' and t.id is not null and t.kind = 'project' and t.status <> 'draft' then
    -- client work already quoted and opened keeps the pay agreed with the client
    if rate is not null and app.pay_for(rate, est) <> t.pay_cents then raise exception 'this client task is already open at the quoted pay; change the quote with the client first'; end if;
    rate := t.rate_cents; pay := t.pay_cents;
  elsif rate is null and p ? 'pay_cents' then
    -- direct database callers (tests, older internal callers) may still give a fixed pay; the API always prices by the hour
    pay := (p ->> 'pay_cents')::int;
    rate := case when round(pay * 60.0 / est / 100) * 100 between 2500 and 7000 then (round(pay * 60.0 / est / 100) * 100)::int end;
  else
    rate := coalesce(rate, app.default_rate_cents(p ->> 'level'));
    if rate not between 2500 and 7000 then raise exception 'the hourly rate is $25 to $70'; end if;
    pay := app.pay_for(rate, est);
  end if;
  if nullif(p ->> 'project_id', '') is not null and not exists (select 1 from app.projects where id = (p ->> 'project_id')::uuid) then raise exception 'unknown client project'; end if;
  if p_id is null then
    insert into app.paid_tasks(code, domain_id, also_open_to, title, summary, instructions, context, requirements, examples, constraints, reviewer_notes, deliverable, required_files, rubric,
                               kind, project_id, confidential, pay_cents, level, hours_allowed, est_minutes, created_by, rate_cents)
    values ('T-' || lpad(nextval('app.paid_task_code_seq')::text, 4, '0'), p ->> 'domain_id', also, trim(p ->> 'title'), trim(p ->> 'summary'), trim(p ->> 'instructions'),
            trim(coalesce(p ->> 'context', '')), req, trim(coalesce(p ->> 'examples', '')), trim(coalesce(p ->> 'constraints', '')), trim(coalesce(p ->> 'reviewer_notes', '')),
            trim(p ->> 'deliverable'), files, rub, coalesce(p ->> 'kind', 'practice'), case when p ->> 'kind' = 'project' then nullif(p ->> 'project_id', '')::uuid end,
            p ->> 'kind' = 'project' and coalesce((p ->> 'confidential')::boolean, false),
            pay, p ->> 'level', coalesce((p ->> 'hours_allowed')::int, 48), coalesce((p ->> 'est_minutes')::int, 60), app.uid(), rate)
    returning id into id_out;
    perform app.log('task.created', 'paid_task', id_out::text, jsonb_build_object('title', p ->> 'title', 'pay_cents', pay, 'rate_cents', rate));
    return id_out;
  end if;
  if t.status not in ('draft', 'open', 'closed') then raise exception 'a task cannot be edited while someone holds it or after it is done'; end if;
  update app.paid_tasks set domain_id = p ->> 'domain_id', also_open_to = also, title = trim(p ->> 'title'), summary = trim(p ->> 'summary'), instructions = trim(p ->> 'instructions'),
    context = trim(coalesce(p ->> 'context', '')), requirements = req, examples = trim(coalesce(p ->> 'examples', '')), constraints = trim(coalesce(p ->> 'constraints', '')),
    reviewer_notes = trim(coalesce(p ->> 'reviewer_notes', '')), kind = coalesce(p ->> 'kind', 'practice'),
    project_id = case when p ->> 'kind' = 'project' then nullif(p ->> 'project_id', '')::uuid end,
    confidential = p ->> 'kind' = 'project' and coalesce((p ->> 'confidential')::boolean, false),
    deliverable = trim(p ->> 'deliverable'), required_files = files, rubric = rub, pay_cents = pay, rate_cents = rate, level = p ->> 'level',
    hours_allowed = coalesce((p ->> 'hours_allowed')::int, 48), est_minutes = coalesce((p ->> 'est_minutes')::int, 60), updated_at = now()
  where id = p_id;
  perform app.log('task.edited', 'paid_task', p_id::text, jsonb_build_object('pay_cents', pay, 'rate_cents', rate));
  return p_id;
end $$;

create or replace function app.task_from_work_order(p_order uuid) returns uuid language plpgsql security definer set search_path = app as $$
declare o app.projects; s jsonb; t uuid; pay int; hrs int;
begin
  if not app.is_admin() then raise exception 'only Cupel can create tasks'; end if;
  select * into o from app.projects where id = p_order;
  if o.id is null or o.kind not in ('task', 'project') then raise exception 'work order not found'; end if;
  if o.status <> 'requested' then raise exception 'tasks are added while the work is with Cupel for review'; end if;
  s := o.spec;
  -- 2.6.2: the expert share of the client's budget, as hours at the Standard rate ($35 an hour); the owner adjusts both in the task editor
  pay := least(140000, greatest(2500, coalesce((o.budget_cents / (1 + (select client_fee_pct from app.task_settings where id) / 100.0))::int, 14000)));
  hrs := least(720, greatest(24, coalesce(((o.wanted_by - current_date) * 24 * 2 / 3)::int, 72)));
  t := app.save_paid_task(null, jsonb_build_object(
    'kind', 'project', 'project_id', o.id, 'confidential', o.confidential, 'domain_id', o.domain_id, 'title', left(o.title, 160), 'summary', s ->> 'summary',
    'instructions', case when o.kind = 'task' then s ->> 'instructions' else (s ->> 'outcome') || E'\n\nScope: ' || (s ->> 'scope') end,
    'context', case when o.kind = 'task' then s ->> 'context' else s ->> 'context' end,
    'requirements', case when o.kind = 'task' then (select jsonb_agg(r ->> 'text') from jsonb_array_elements(s -> 'requirements') r)
                         else (select coalesce(jsonb_agg(x), '["Meets the acceptance criteria in the brief"]'::jsonb) from (select left(trim(l), 600) x from regexp_split_to_table(s ->> 'acceptance', E'\n+') l where length(trim(l)) >= 5 limit 15) a) end,
    'examples', case when o.kind = 'task' then s ->> 'examples' else '' end,
    'constraints', case when o.kind = 'task' then s ->> 'constraints' else s ->> 'milestones' end,
    'deliverable', case when o.kind = 'task' then s ->> 'deliverable' else 'Everything the acceptance criteria name, in one zip, with a README.md explaining it' end,
    'required_files', case when o.kind = 'task' then s -> 'required_files' else '["README.md"]'::jsonb end,
    'rubric', case when o.kind = 'task' then (select jsonb_agg(jsonb_build_object('criterion', c ->> 'criterion', 'weight', (c ->> 'weight')::int)) from jsonb_array_elements(s -> 'criteria') c)
                   else '[{"criterion": "Meets every acceptance criterion in the brief", "weight": 70}, {"criterion": "Clear, documented and easy to check", "weight": 30}]'::jsonb end,
    'rate_cents', 3500, 'level', 'standard', 'hours_allowed', hrs, 'est_minutes', least(1200, greatest(30, (round(pay * 60.0 / 3500 / 30) * 30)::int)),
    'reviewer_notes', 'From work order ' || left(o.id::text, 8) || ' (' || o.title || '). Check the business''s spec before quoting.'));
  if o.attachment_name is not null then
    insert into app.task_blobs(kind, ref_id, bytes, size_bytes) select 'starter', t, bytes, size_bytes from app.task_blobs where kind = 'brief' and ref_id = p_order and bytes is not null
    on conflict (kind, ref_id) do update set bytes = excluded.bytes, size_bytes = excluded.size_bytes;
    update app.paid_tasks set starter_name = o.attachment_name, starter_size = o.attachment_size where id = t and exists (select 1 from app.task_blobs where kind = 'starter' and ref_id = t);
  end if;
  return t;
end $$;

-- the new rates, now: open and draft calibration work and client drafts not yet quoted; claimed work keeps its agreed pay
do $$
declare n_cal int; n_client int;
begin
  update app.paid_tasks t set rate_cents = app.default_rate_cents(t.level), pay_cents = app.pay_for(app.default_rate_cents(t.level), t.est_minutes), updated_at = now()
   where t.kind = 'practice' and t.status in ('draft', 'open', 'closed') and t.retired_at is null;
  get diagnostics n_cal = row_count;
  update app.paid_tasks t set rate_cents = app.default_rate_cents(t.level), pay_cents = app.pay_for(app.default_rate_cents(t.level), t.est_minutes), updated_at = now()
   where t.kind = 'project' and t.status = 'draft' and exists (select 1 from app.projects p where p.id = t.project_id and p.status in ('requested', 'returned'));
  get diagnostics n_client = row_count;
  -- everything else keeps its pay; it shows an hourly rate only where that pay already works out at $25 to $70 an hour
  update app.paid_tasks t set rate_cents = (round(t.pay_cents * 60.0 / t.est_minutes / 100) * 100)::int
   where t.rate_cents is null and t.kind <> 'starter' and round(t.pay_cents * 60.0 / t.est_minutes / 100) * 100 between 2500 and 7000;
  insert into app.audit_log(actor, action, entity, entity_id, detail)
  values (null, 'task.repriced', 'task_settings', 'rates', jsonb_build_object('calibration', n_cal, 'client_drafts', n_client, 'rates', '{"basic": 2500, "standard": 3500, "advanced": 5000, "expert": 7000}'::jsonb));
end $$;

update app.task_settings set terms_version = 'tasks-2026-11d', updated_at = now() where id;
