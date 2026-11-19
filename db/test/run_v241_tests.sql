-- Cupel 2.4.1 database tests: starter work reviewed automatically (accept with a score, changes, the third miss ends the
-- attempt), only the server can do it, only for starter tasks; the owner's list; overturning an acceptance revokes a
-- starter passport that no longer qualifies. Runs after the 2.4 suite (see db/test/run.sh).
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

insert into app.profiles(id, full_name, email) values
  ('00000000-0000-0000-0000-0000000a2411', 'Auto Admin', 'aadmin@cupel.test'), ('00000000-0000-0000-0000-0000000f2411', 'Auto Learner', 'al1@cupel.test'),
  ('00000000-0000-0000-0000-0000000f2412', 'Auto Learner Two', 'al2@cupel.test');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000a2411', 'admin');

-- ===== accepted automatically, with the model's score =====
do $$ declare c uuid; s uuid; r text; begin
  c := pg_temp.claim('00000000-0000-0000-0000-0000000f2411', 'S-0016');
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2411', c, 1);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2411');
  perform pg_temp.fails(format('select app.auto_review_starter(%L, %L, 5, %L)', s, 'accepted', 'I approve my own work, thank you.'), 'permission');
  r := pg_temp.auto(s, 'accepted', 4);
  if r <> 'accepted' then raise exception 'FAIL: decision %', r; end if;
  if pg_temp.v(format('select status from app.task_claims where id = %L', c)) <> 'accepted' then raise exception 'FAIL: claim not accepted'; end if;
  if pg_temp.v(format('select automatic::text || (reviewer_id is null)::text || score from app.task_reviews where submission_id = %L', s)) <> 'truetrue4' then raise exception 'FAIL: review row'; end if;
  if pg_temp.auto(s, 'accepted', 5) <> 'not_waiting' then raise exception 'FAIL: reviewed twice'; end if;
  raise notice 'PASS: only the server records an automatic review; an accepted starter task gets the model''s score, once';
end $$;

-- ===== changes twice, then the third miss ends the attempt =====
do $$ declare c uuid; s uuid; begin
  c := pg_temp.claim('00000000-0000-0000-0000-0000000f2411', 'S-0017');
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2411', c, 2);
  perform pg_temp.as_service();
  perform pg_temp.fails(format('select app.auto_review_starter(%L, %L, 2, %L)', s, 'accepted', 'Reviewed automatically: too low to accept.'), 'score from 3 to 5');
  perform pg_temp.fails(format('select app.auto_review_starter(%L, %L, null, %L)', s, 'rejected', 'Reviewed automatically: not good.'), 'accepts or asks for changes');
  if pg_temp.auto(s, 'changes', null) <> 'changes' then raise exception 'FAIL: first changes'; end if;
  if pg_temp.v(format('select status from app.task_claims where id = %L', c)) <> 'changes' then raise exception 'FAIL: not sent back'; end if;
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2411', c, 3);
  if pg_temp.auto(s, 'changes', null) <> 'changes' then raise exception 'FAIL: second changes'; end if;
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2411', c, 4);
  if pg_temp.auto(s, 'changes', null) <> 'rejected' then raise exception 'FAIL: third miss not ended'; end if;
  if pg_temp.v(format('select status from app.task_claims where id = %L', c)) <> 'rejected' or pg_temp.v(format('select feedback from app.task_reviews where submission_id = %L', s)) not like '%take the task again%' then raise exception 'FAIL: ended attempt'; end if;
  c := pg_temp.claim('00000000-0000-0000-0000-0000000f2411', 'S-0017');
  if c is null then raise exception 'FAIL: cannot take it again'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2411'); perform app.release_task_claim(c);
  raise notice 'PASS: work that misses is sent back for changes twice; the third miss ends the attempt and the learner can take the task again';
end $$;

-- ===== starter tasks only; switched off by the setting =====
do $$ declare c uuid; s uuid; begin
  perform pg_temp.as_service();
  perform pg_temp.fails($q$select app.auto_review_starter((select s.id from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id where t.kind <> 'starter' limit 1), 'accepted', 4, 'Reviewed automatically: should be refused.')$q$, '');
  execute 'reset role'; update app.task_settings set starter_auto_review = false;
  c := pg_temp.claim('00000000-0000-0000-0000-0000000f2412', 'S-0016');
  s := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2412', c, 5);
  if pg_temp.auto(s, 'accepted', 5) <> 'off' then raise exception 'FAIL: setting ignored'; end if;
  if pg_temp.v(format('select status from app.task_claims where id = %L', c)) <> 'submitted' then raise exception 'FAIL: decided while off'; end if;
  execute 'reset role'; update app.task_settings set starter_auto_review = true;
  raise notice 'PASS: automatic review is for starter tasks only, and the owner can switch it off (the work then waits for Cupel)';
end $$;

-- ===== a passport through automatic reviews, the owner's list, and overturning =====
do $$ declare c uuid; s uuid; begin
  c := pg_temp.claim('00000000-0000-0000-0000-0000000f2411', 'S-0017'); s := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2411', c, 6); perform pg_temp.auto(s, 'accepted', 4);
end $$;
do $$ declare c uuid; s uuid; code text; lst jsonb; rid uuid; out jsonb; begin
  c := pg_temp.claim('00000000-0000-0000-0000-0000000f2411', 'S-0018'); s := pg_temp.hand_in('00000000-0000-0000-0000-0000000f2411', c, 7); perform pg_temp.auto(s, 'accepted', 5);
  code := pg_temp.v($q$select public_code from app.passports where expert_id = '00000000-0000-0000-0000-0000000f2411' and basis = 'starter_tasks' and status = 'active'$q$);
  if code is null then raise exception 'FAIL: no passport after three automatic acceptances'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000f2411');
  perform pg_temp.fails('select app.admin_auto_reviews(10)', 'administrator');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000a2411');
  lst := app.admin_auto_reviews(50);
  if jsonb_array_length(lst) < 6 or lst -> 0 -> 'task' ->> 'code' <> 'S-0018' or lst -> 0 -> 'passport' ->> 'code' <> code then raise exception 'FAIL: list %', left(lst::text, 300); end if;
  rid := (lst -> 0 ->> 'review_id')::uuid;
  perform pg_temp.fails(format('select app.overturn_auto_review(%L, %L)', rid, 'short'), '10 characters');
  perform pg_temp.fails(format('select app.overturn_auto_review(%L, %L)', (select x ->> 'review_id' from jsonb_array_elements(lst) x where x ->> 'decision' = 'changes' limit 1), 'The reasoning does not hold.'), 'only an automatic acceptance');
  out := app.overturn_auto_review(rid, 'The rubric weights do not add up to 100 and two anchors are missing.');
  if (out ->> 'passports_revoked')::int <> 1 then raise exception 'FAIL: passport not revoked %', out; end if;
  if pg_temp.v(format('select status from app.passports where public_code = %L', code)) <> 'revoked' then raise exception 'FAIL: passport status'; end if;
  if pg_temp.v(format('select decision || automatic::text from app.task_reviews where id = %L', rid)) <> 'rejectedfalse' then raise exception 'FAIL: review not overturned'; end if;
  if pg_temp.v(format('select feedback from app.task_reviews where id = %L', rid)) not like '%Overturned on review by Cupel: The rubric weights%' then raise exception 'FAIL: reason not shown'; end if;
  perform pg_temp.fails(format('select app.overturn_auto_review(%L, %L)', rid, 'Twice is not possible.'), 'only an automatic acceptance');
  raise notice 'PASS: three automatic acceptances earn a passport; the owner sees every automatic decision and can overturn one, which revokes a passport that no longer qualifies';
end $$;

reset role;
do $$ begin raise notice 'ALL 2.4.1 TESTS PASSED'; end $$;
