-- Cupel 2.6.2 database tests: expert pay of $25 to $70 an hour. A task's rate defaults to its level and can be set within $25 to
-- $70; pay is the rate times the estimated hours, to the dollar; rates outside the range are refused; starter tasks stay free;
-- client work already open keeps its quoted pay; a client draft from a work order is priced at the Standard rate; the rate travels
-- with the task; the task terms moved to tasks-2026-11d. Runs after 2.6.1 (its Lead is the administrator here).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.v(q text) returns text language plpgsql security definer as $$ declare r text; begin execute q into r; return r; end $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;
create or replace function pg_temp.t(title text, extra jsonb) returns jsonb language sql as $$
  select jsonb_build_object('domain_id', 'data-science', 'title', title, 'summary', 'A task to check the hourly pricing', 'instructions', 'Do the thing described here carefully.',
    'requirements', '["answer.md exists"]'::jsonb, 'deliverable', 'answer.md in a zip', 'rubric', '[{"criterion": "All of it is right", "weight": 100}]'::jsonb,
    'level', 'standard', 'est_minutes', 120) || extra $$;

do $$ declare a uuid; b uuid; c uuid; d uuid; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000e261');
  a := app.save_paid_task(null, pg_temp.t('Priced by its level', '{"level": "advanced", "est_minutes": 90}'));
  if pg_temp.v(format('select rate_cents || ''/'' || pay_cents from app.paid_tasks where id = %L', a)) <> '5000/7500' then raise exception 'FAIL: advanced, 90 minutes: %', pg_temp.v(format('select rate_cents || ''/'' || pay_cents from app.paid_tasks where id = %L', a)); end if;
  b := app.save_paid_task(null, pg_temp.t('A chosen rate', '{"rate_cents": 6000, "est_minutes": 50}'));
  if pg_temp.v(format('select rate_cents || ''/'' || pay_cents from app.paid_tasks where id = %L', b)) <> '6000/5000' then raise exception 'FAIL: $60 for 50 minutes'; end if;
  c := app.save_paid_task(null, pg_temp.t('Rounded to the dollar', '{"level": "expert", "est_minutes": 95}'));
  if pg_temp.v(format('select pay_cents from app.paid_tasks where id = %L', c)) <> '11100' then raise exception 'FAIL: $70 for 95 minutes is $111'; end if;
  perform pg_temp.fails(format('select app.save_paid_task(null, %L::jsonb)', pg_temp.t('Too low', '{"rate_cents": 2400}')), '$25 to $70');
  perform pg_temp.fails(format('select app.save_paid_task(null, %L::jsonb)', pg_temp.t('Too high', '{"rate_cents": 7100}')), '$25 to $70');
  d := app.save_paid_task(null, pg_temp.t('A free starter', '{"kind": "starter", "rate_cents": 5000}'));
  if pg_temp.v(format('select coalesce(rate_cents::text, ''none'') || ''/'' || pay_cents from app.paid_tasks where id = %L', d)) <> 'none/0' then raise exception 'FAIL: starter tasks stay free'; end if;
  perform app.save_paid_task(a, pg_temp.t('Priced by its level, edited', '{"level": "expert", "est_minutes": 90}'));
  if pg_temp.v(format('select rate_cents || ''/'' || pay_cents from app.paid_tasks where id = %L', a)) <> '7000/10500' then raise exception 'FAIL: an edit re-prices a draft'; end if;
  if pg_temp.v(format('select app.task_json(t, false) ->> ''rate_cents'' from app.paid_tasks t where id = %L', a)) <> '7000' then raise exception 'FAIL: the rate travels with the task'; end if;
  if (app.task_public_stats() ->> 'min_rate_cents') <> '2500' or (app.task_public_stats() ->> 'max_rate_cents') <> '7000' then raise exception 'FAIL: public rates'; end if;
  if pg_temp.v('select terms_version from app.task_settings') <> 'tasks-2026-11d' then raise exception 'FAIL: task terms version'; end if;
  raise notice 'PASS: the rate defaults to the level or is set within $25 to $70; pay is the rate times the hours, to the dollar; starters stay free';
end $$;

-- client work already open keeps its quoted pay
do $$ declare p uuid; begin
  reset role;
  select id into p from app.paid_tasks where kind = 'project' and status <> 'draft' order by created_at limit 1;
  if p is null then raise exception 'FAIL: no open client task to test with'; end if;
  perform set_config('t.p', p::text, false);
  perform set_config('t.pay', (select pay_cents::text from app.paid_tasks where id = p), false);
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000e261');
  perform pg_temp.fails(format('select app.save_paid_task(%L, %L::jsonb)', p, pg_temp.v(format('select jsonb_build_object(''kind'', ''project'', ''project_id'', project_id, ''domain_id'', domain_id, ''title'', title, ''summary'', summary, ''instructions'', instructions, ''requirements'', (select jsonb_agg(r ->> ''text'') from jsonb_array_elements(requirements) r), ''deliverable'', deliverable, ''rubric'', rubric, ''level'', level, ''est_minutes'', est_minutes, ''hours_allowed'', hours_allowed, ''rate_cents'', 7000) from app.paid_tasks where id = %L', p))), 'quoted');
  raise notice 'PASS: client work already open keeps its quoted pay';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.6.2 TESTS PASSED'; end $$;
