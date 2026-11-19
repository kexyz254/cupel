-- Cupel database tests: run against a fresh database after the migration and seed (see db/test/run.sh).
-- Each block prints PASS or stops the run with FAIL. Identities are switched the way the API will: a JWT subject claim plus a database role.
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.act(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;

-- fixtures (written as the database owner, the way an admin bootstrap or the auth hook would)
insert into app.profiles(id, full_name) values
  ('00000000-0000-0000-0000-0000000000a1', 'Admin'), ('00000000-0000-0000-0000-0000000000b1', 'Reviewer One'),
  ('00000000-0000-0000-0000-0000000000b2', 'Reviewer Two'), ('00000000-0000-0000-0000-0000000000e1', 'Expert One'),
  ('00000000-0000-0000-0000-0000000000e2', 'Expert Two'), ('00000000-0000-0000-0000-0000000000c1', 'Client A'),
  ('00000000-0000-0000-0000-0000000000c2', 'Client B');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-0000000000b1', 'reviewer'), ('00000000-0000-0000-0000-0000000000b2', 'reviewer');
insert into app.expert_profiles(user_id, headline) values ('00000000-0000-0000-0000-0000000000e1', 'Numerical PDEs'), ('00000000-0000-0000-0000-0000000000e2', 'Compilers');

-- ===== Scenario 1: expert verification =====
select pg_temp.act('00000000-0000-0000-0000-0000000000b1'); set role authenticated;
do $$ begin perform app.assign_assessment('00000000-0000-0000-0000-0000000000e1', (select id from app.assessment_templates where code = 'sci-tasks'));
  raise exception 'FAIL: a reviewer assigned an assessment';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: only an administrator can assign an assessment'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ declare a uuid; b uuid; begin
  a := app.assign_assessment('00000000-0000-0000-0000-0000000000e1', (select id from app.assessment_templates where code = 'sci-tasks'));
  b := app.assign_assessment('00000000-0000-0000-0000-0000000000e2', (select id from app.assessment_templates where code = 'code-tasks'));
  perform set_config('t.a', a::text, false); perform set_config('t.b', b::text, false);
  raise notice 'PASS: administrator assigned two assessments';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000e1'); set role authenticated;
do $$ begin
  if (select count(*) from app.assessment_keys) <> 0 then raise exception 'FAIL: an expert can read answer keys'; end if;
  if (select count(*) from app.assessment_templates) <> 15 then raise exception 'FAIL: expert cannot read the public briefs'; end if;
  raise notice 'PASS: expert reads the 15 public briefs and rubrics but no answer keys';
end $$;
do $$ begin update app.expert_profiles set status = 'verified' where user_id = app.uid(); raise exception 'FAIL: expert set their own status';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: expert cannot change their own verification status'; end $$;
do $$ begin perform app.submit_assessment(current_setting('t.b')::uuid, '{"p1": "x"}'); raise exception 'FAIL: expert submitted someone else''s assessment';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: expert cannot submit another expert''s assessment'; end $$;
do $$ begin perform app.submit_assessment(current_setting('t.a')::uuid, '{"p1": "1. T1 uses exp(-t/T) ...", "p2": "A diffusion task verified by limits ..."}', array['https://example.com/repo'], '{"ai": true, "nda": true}');
  raise notice 'PASS: expert submitted their assessment';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ begin perform app.assign_reviewers(current_setting('t.a')::uuid, '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1'); raise exception 'FAIL: one reviewer counted twice';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: two different reviewers are required'; end $$;
do $$ begin perform app.assign_reviewers(current_setting('t.a')::uuid, '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000e2'); raise exception 'FAIL: a non-reviewer was assigned';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: only people with the reviewer role can review'; end $$;
do $$ begin perform app.assign_reviewers(current_setting('t.a')::uuid, '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b2'); raise notice 'PASS: two reviewers assigned'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000b1'); set role authenticated;
do $$ declare ra uuid; begin
  select id into ra from app.review_assignments where reviewer_id = app.uid(); perform set_config('t.ra1', ra::text, false);
  if (select count(*) from app.assessment_keys) <> 1 then raise exception 'FAIL: assigned reviewer cannot read the key for their template only'; end if;
  begin perform app.save_review(ra, '{"c1": 2}'); raise exception 'FAIL: incomplete scores accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.save_review(ra, '{"c1": 2, "c2": 3, "c3": 3, "c4": 3, "c5": 3, "c6": 3}', '{"c1": "found 5 of 9"}', 'hold', false);
  raise notice 'PASS: reviewer one reads only their template''s key, incomplete scores are refused, draft saved';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000b2'); set role authenticated;
do $$ declare ra uuid; begin
  select id into ra from app.review_assignments where reviewer_id = app.uid(); perform set_config('t.ra2', ra::text, false);
  if (select count(*) from app.reviews) <> 0 then raise exception 'FAIL: reviewer two sees reviewer one''s draft'; end if;
  perform app.save_review(ra, '{"c1": 4, "c2": 3, "c3": 3, "c4": 3, "c5": 3, "c6": 3}', '{"c1": "found 8 of 9"}', 'pass', true);
  if (select count(*) from app.reviews) <> 1 then raise exception 'FAIL: reviewer two sees more than their own review'; end if;
  raise notice 'PASS: blind review: reviewer two cannot see reviewer one''s unsubmitted scores';
end $$;
do $$ begin perform app.save_review(current_setting('t.ra2')::uuid, '{"c1": 0, "c2": 0, "c3": 0, "c4": 0, "c5": 0, "c6": 0}', '{}', 'fail', true); raise exception 'FAIL: submitted review changed';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: a submitted review cannot be changed'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000b1'); set role authenticated;
do $$ begin
  if (select count(*) from app.reviews) <> 1 then raise exception 'FAIL: reviewer one saw reviewer two''s scores before submitting'; end if;
  perform app.save_review(current_setting('t.ra1')::uuid, '{"c1": 2, "c2": 3, "c3": 3, "c4": 3, "c5": 3, "c6": 3}', '{"c1": "found 5 of 9"}', 'hold', true);
  if (select count(*) from app.reviews) <> 2 then raise exception 'FAIL: reviewer one cannot see both reviews after submitting'; end if;
  begin perform app.decide_assessment(current_setting('t.a')::uuid); raise exception 'FAIL: a reviewer recorded the decision';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: scores become visible only after a reviewer submits; reviewers cannot decide';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000e1'); set role authenticated;
do $$ begin
  if (select count(*) from app.reviews) <> 0 or (select count(*) from app.review_assignments) <> 0 then raise exception 'FAIL: expert can see reviews or reviewer identities'; end if;
  raise notice 'PASS: expert cannot see reviews or who reviewed them';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ declare ag jsonb; code text; begin
  ag := app.review_agreement(current_setting('t.a')::uuid);
  if not (ag ->> 'needs_adjudication')::boolean then raise exception 'FAIL: a 2-point split was not flagged: %', ag; end if;
  begin perform app.decide_assessment(current_setting('t.a')::uuid); raise exception 'FAIL: decided without adjudicating a split';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.issue_passport(current_setting('t.a')::uuid); raise exception 'FAIL: passport issued without a decision';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.adjudicate(current_setting('t.a')::uuid, '{"c1": 3, "c2": 3, "c3": 3, "c4": 3, "c5": 3, "c6": 3}', 'Seven of nine defects found with workable fixes; reviewer one under-counted.');
  if app.decide_assessment(current_setting('t.a')::uuid) <> 'pass' then raise exception 'FAIL: expected a pass'; end if;
  code := app.issue_passport(current_setting('t.a')::uuid); perform set_config('t.code', code, false);
  if (select status from app.expert_profiles where user_id = '00000000-0000-0000-0000-0000000000e1') <> 'verified' then raise exception 'FAIL: expert not verified'; end if;
  raise notice 'PASS: split flagged, adjudicated, decided (pass), passport % issued, expert verified', code;
end $$;
reset role; set role anon;
do $$ begin
  if (select status from app.passport_verifications where public_code = current_setting('t.code')) <> 'active' then raise exception 'FAIL: public verification failed'; end if;
  raise notice 'PASS: anyone can verify the passport code without seeing private data';
end $$;
do $$ begin perform count(*) from app.passports; raise exception 'FAIL: anonymous visitor read the passports table';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: anonymous visitors cannot read passport records'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ begin
  perform app.set_passport_status(current_setting('t.code'), 'revoked', 'Test of revocation workflow');
  if (select status from app.expert_profiles where user_id = '00000000-0000-0000-0000-0000000000e1') <> 'suspended' then raise exception 'FAIL: expert still verified after revocation'; end if;
  begin perform app.set_passport_status(current_setting('t.code'), 'active', 'Trying to restore a revoked passport'); raise exception 'FAIL: revoked passport restored';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: revocation suspends the expert and cannot be undone';
end $$;

-- ===== Scenario 4: security and organisation isolation =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000c1'); set role authenticated;
do $$ declare o uuid; begin o := app.create_organization('Org A'); perform set_config('t.orgA', o::text, false); perform app.request_project(o, 'Audit of 20 coding tasks', 'audit'); raise notice 'PASS: client A created an organisation and requested an audit'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000c2'); set role authenticated;
do $$ begin
  perform app.create_organization('Org B');
  if (select count(*) from app.projects) <> 0 or (select count(*) from app.organizations) <> 1 then raise exception 'FAIL: client B sees client A''s data'; end if;
  begin perform app.request_project(current_setting('t.orgA')::uuid, 'Injected', 'audit'); raise exception 'FAIL: client B wrote into org A';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  if (select count(*) from app.expert_profiles) <> 0 or (select count(*) from app.submissions) <> 0 or (select count(*) from app.audit_log) <> 0 then raise exception 'FAIL: client sees expert, submission or audit data'; end if;
  raise notice 'PASS: client B cannot read or write organisation A, expert records, submissions or the audit log';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000e2'); set role authenticated;
do $$ begin
  if (select count(*) from app.expert_profiles) <> 1 or (select count(*) from app.submissions) <> 0 or (select count(*) from app.passports) <> 0 then raise exception 'FAIL: expert two sees another expert''s records'; end if;
  raise notice 'PASS: an expert sees only their own records';
end $$;

-- ===== Scenario 2 (payment core): an invoice is paid only by a verified server-side record =====
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ begin perform app.create_invoice(current_setting('t.orgA')::uuid, null, 'CP-INV-0001', 75000); raise notice 'PASS: administrator issued invoice CP-INV-0001 for $750.00'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000c1'); set role authenticated;
do $$ begin perform app.record_verified_payment('CP-INV-0001', 'FAKE-CAPTURE', 75000, 'USD', '{}'); raise exception 'FAIL: a client marked their own invoice paid';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: a client cannot mark an invoice paid (%)', sqlerrm; end $$;
reset role; set role service_role;
do $$ begin perform app.record_verified_payment('CP-INV-0001', 'CAPTURE-1', 50000, 'USD', '{}'); raise exception 'FAIL: underpayment accepted';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: a payment that does not match the invoice is refused'; end $$;
do $$ begin perform app.record_verified_payment('CP-INV-0001', 'CAPTURE-1', 75000, 'USD', '{"source": "verified webhook"}'); raise notice 'PASS: verified payment recorded by the server role'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000c1'); set role authenticated;
do $$ begin if (select status from app.invoices where number = 'CP-INV-0001') <> 'paid' then raise exception 'FAIL: invoice not paid for its owner'; end if; raise notice 'PASS: client A sees their invoice as paid'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000c2'); set role authenticated;
do $$ begin if (select count(*) from app.invoices) + (select count(*) from app.payments) <> 0 then raise exception 'FAIL: client B sees client A''s invoices'; end if; raise notice 'PASS: client B cannot see client A''s invoices or payments'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-0000000000a1'); set role authenticated;
do $$ declare n int; begin select count(*) into n from app.audit_log; if n < 12 then raise exception 'FAIL: audit trail incomplete (% entries)', n; end if; raise notice 'PASS: % sensitive actions recorded in the audit log', n; end $$;
reset role;
\echo ALL TESTS PASSED
