-- Cupel 2.5.3 database tests: the automatic review queue. A hand-in is queued once; a run takes one item at a time (never the same
-- one twice); failures wait 4 minutes and stop after 4 tries; work decided by hand or replaced leaves the queue; client work is never
-- queued; only the server can drive it. Runs after the other suites (see db/test/run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', false); execute 'set role service_role'; end $$;
create or replace function pg_temp.v(q text) returns text language plpgsql security definer as $$ declare r text; begin execute q into r; return r; end $$;
create or replace function pg_temp.zip(n int default 0) returns text language sql as $$ select encode(decode('504b0506' || repeat('00', 18) || lpad(to_hex(n), 2, '0'), 'hex'), 'base64') $$;
create or replace function pg_temp.fails(q text, expect text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if expect <> '' and sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % gave "%" (wanted "%")', q, sqlerrm, expect; end if;
    return;
  end;
  raise exception 'FAIL: this should have been refused: %', q;
end $$;
create or replace function pg_temp.task(code text) returns uuid language sql security definer as $$ select id from app.paid_tasks where code = $1 $$;
-- hand in version n of a claim (each version a different zip)
create or replace function pg_temp.hand_in(u text, c uuid, n int) returns uuid language plpgsql as $$
declare s uuid;
begin
  perform pg_temp.as_service();
  perform app.store_task_precheck(c, encode(sha256(decode(pg_temp.zip(n), 'base64')), 'hex'), '{"ok": true}', 'off', null);
  perform pg_temp.as_user(u);
  s := app.submit_task_work(c, 'answer.zip', pg_temp.zip(n), '[]', '{"ok": true}', 'Attempt ' || n, '{}');
  return s;
end $$;
create or replace function pg_temp.claim(u text, code text) returns uuid language plpgsql as $$
begin perform pg_temp.as_user(u); perform app.accept_task_terms('tasks-2026-11e'); return app.claim_paid_task(pg_temp.task(code)); end $$;
create or replace function pg_temp.auto(s uuid, d text, sc int) returns text language plpgsql as $$
declare r text; begin perform pg_temp.as_service(); r := app.auto_review_starter(s, d, sc, 'Reviewed automatically by Cupel''s checker. Feedback for the learner.'); return r; end $$;

create or replace function pg_temp.x(q text) returns void language plpgsql security definer as $$ begin execute q; end $$;
insert into app.profiles(id, full_name, email) values ('00000000-0000-0000-0000-0000000f2531', 'Queue Learner', 'q1@cupel.test'),
  ('00000000-0000-0000-0000-0000000f2532', 'Queue Learner Two', 'q2@cupel.test');
select pg_temp.as_service(); reset role;
update app.task_submissions set auto_state = 'skipped' where auto_state in ('queued', 'running', 'failed');   -- earlier suites' leftovers

do $$ declare c1 uuid; c2 uuid; s1 uuid; s2 uuid; j jsonb; k jsonb; begin
  c1 := pg_temp.claim('00000000-0000-0000-0000-0000000f2531', 'S-0017');
  c2 := pg_temp.claim('00000000-0000-0000-0000-0000000f2532', 'S-0018');
  s1 := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2531', c1, 1);
  s2 := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2532', c2, 1);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2531');
  perform pg_temp.fails(format('select app.queue_auto_review(%L)', s1), 'permission');
  perform pg_temp.fails('select app.next_auto_review()', 'permission');
  perform pg_temp.as_service();
  if not app.queue_auto_review(s1) or not app.queue_auto_review(s2) then raise exception 'FAIL: hand-ins are queued'; end if;
  perform app.queue_auto_review(s1);   -- twice: still one item
  j := app.next_auto_review(); k := app.next_auto_review();
  if (j ->> 'id')::uuid <> s1 or (k ->> 'id')::uuid <> s2 or j ->> 'kind' <> 'starter' then raise exception 'FAIL: oldest first, each once: % %', j, k; end if;
  if app.next_auto_review() is not null then raise exception 'FAIL: nothing else to take while both are running'; end if;
  if pg_temp.v(format('select auto_state || auto_attempts from app.task_submissions where id = %L', s1)) <> 'running1' then raise exception 'FAIL: running, first try'; end if;
  perform app.finish_auto_review(s1, 'failed', 'the first look took too long');
  if app.next_auto_review() is not null then raise exception 'FAIL: a failure waits before the next try'; end if;
  perform pg_temp.x(format('update app.task_submissions set auto_claimed_at = now() - interval ''5 minutes'' where id = %L', s1));
  if (app.next_auto_review() ->> 'attempt')::int <> 2 then raise exception 'FAIL: second try after the wait'; end if;
  perform pg_temp.x(format('update app.task_submissions set auto_state = ''failed'', auto_attempts = 4, auto_claimed_at = now() - interval ''1 hour'' where id = %L', s1));
  if app.next_auto_review() is not null then raise exception 'FAIL: four tries at most'; end if;
  if app.auto_review_state(s1) ->> 'state' <> 'failed' then raise exception 'FAIL: state for the worker'; end if;
  if not app.queue_auto_review(s1) or pg_temp.v(format('select auto_attempts from app.task_submissions where id = %L', s1)) <> '0' then raise exception 'FAIL: Cupel can queue it again with fresh tries'; end if;
  -- decided meanwhile: it leaves the queue without a run
  perform app.auto_review_starter(s1, 'accepted', 4, 'Reviewed automatically by Cupel''s checker. All requirements met.');
  if app.next_auto_review() is not null then raise exception 'FAIL: decided work is not taken'; end if;
  if pg_temp.v(format('select auto_state from app.task_submissions where id = %L', s1)) <> 'skipped' then raise exception 'FAIL: decided work is marked skipped'; end if;
  if app.queue_auto_review(s1) then raise exception 'FAIL: decided work cannot be queued again'; end if;
  -- a stuck run is taken again after 10 minutes
  perform pg_temp.x(format('update app.task_submissions set auto_claimed_at = now() - interval ''11 minutes'' where id = %L', s2));
  if (app.next_auto_review() ->> 'id')::uuid <> s2 then raise exception 'FAIL: a run that died is picked up again'; end if;
  perform app.finish_auto_review(s2, 'done');
  raise notice 'PASS: the queue takes each hand-in once, oldest first, retries failures after a wait (4 tries), drops work decided meanwhile, and only the server drives it';
end $$;

reset role;
do $$ begin
  if exists (select 1 from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id
             where t.kind = 'project' and app.queue_auto_review(s.id)) then raise exception 'FAIL: client work is never queued'; end if;
  raise notice 'PASS: client work is never queued';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.5.3 TESTS PASSED'; end $$;
