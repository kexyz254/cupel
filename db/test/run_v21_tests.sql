-- Cupel 2.1 database tests: self-started assessments and preflight, drafts, checked submission, answer-key hints,
-- and invoice payment claims. Runs on a fresh database after every migration (see db/test/run.sh).
\set ON_ERROR_STOP 1
\set QUIET 1
create or replace function pg_temp.act(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;
create or replace function pg_temp.pf() returns jsonb language sql as $$
  select '{"rules_read": true, "own_work": true, "no_confidential": true, "live_call": true, "time_ok": true}'::jsonb $$;

insert into app.profiles(id, full_name) values
  ('00000000-0000-0000-0000-00000000aa01', 'Admin Two'), ('00000000-0000-0000-0000-00000000bb01', 'Reviewer A'),
  ('00000000-0000-0000-0000-00000000bb02', 'Reviewer B'), ('00000000-0000-0000-0000-00000000ee01', 'New Candidate'),
  ('00000000-0000-0000-0000-00000000ee02', 'Other Candidate'), ('00000000-0000-0000-0000-00000000cc01', 'Client One'),
  ('00000000-0000-0000-0000-00000000cc02', 'Client Two');
insert into app.platform_roles(user_id, role) values ('00000000-0000-0000-0000-00000000aa01', 'admin'),
  ('00000000-0000-0000-0000-00000000bb01', 'reviewer'), ('00000000-0000-0000-0000-00000000bb02', 'reviewer');
insert into app.expert_profiles(user_id, headline) values ('00000000-0000-0000-0000-00000000ee02', 'Contracts lawyer');
-- a template in a domain whose assessment is not designed yet (written as the owner)
insert into app.assessment_templates(code, domain_id, title, version, brief, rubric)
  values ('not-open', 'marketing-business', 'Not open yet', '0.1', '{"parts": []}', '[{"id": "c1", "name": "x", "weight": 100}]');

-- ===== catalog =====
set role anon;
do $$ begin
  if (select count(*) from app.domains) <> 14 then raise exception 'FAIL: expected 14 domains'; end if;
  if (select count(*) from app.assessment_templates where code in ('gen-trainer', 'fact-check', 'data-analysis', 'finance-reasoning', 'edu-items', 'research-methods', 'security-review', 'contract-analysis')) <> 8 then raise exception 'FAIL: the eight 2.1 assessments are not public'; end if;
  if (select count(*) from app.domains where readiness = 'assessment_designed') < 10 then raise exception 'FAIL: domains with assessments are not marked designed'; end if;
  if (select brief ->> 'track' from app.assessment_templates where code = 'gen-trainer') <> 'generalist' then raise exception 'FAIL: generalist track missing'; end if;
  if (select (brief -> 'parts' -> 1 ->> 'linksRequired')::boolean from app.assessment_templates where code = 'code-tasks') is not true then raise exception 'FAIL: code tasks should require a link'; end if;
  raise notice 'PASS: 14 domains; the eight new assessments are public, with tracks; code tasks require a link';
end $$;
reset role;
do $$ begin
  if (select count(*) from app.assessment_keys k join app.assessment_templates t on t.id = k.template_id where jsonb_path_exists(k.key, '$.defects[*].terms')) <> 12 then raise exception 'FAIL: every key should carry hint terms'; end if;
  raise notice 'PASS: all 12 answer keys carry hint terms';
end $$;

-- ===== self-start with preflight =====
select pg_temp.act('00000000-0000-0000-0000-00000000ee01'); set role authenticated;
do $$ begin perform app.start_assessment('gen-trainer', '{"rules_read": true}'::jsonb, 'Careful generalist'); raise exception 'FAIL: started without a full preflight';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%preflight%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end $$;
do $$ begin perform app.start_assessment('gen-trainer', pg_temp.pf(), ''); raise exception 'FAIL: started without saying what field';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; end $$;
do $$ begin perform app.start_assessment('not-open', pg_temp.pf(), 'Marketing'); raise exception 'FAIL: started an assessment whose domain is not open';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; end $$;
do $$ begin perform app.start_assessment('no-such-code', pg_temp.pf(), 'Marketing'); raise exception 'FAIL: started an unknown assessment';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; end $$;
do $$ declare a uuid; r record; begin
  a := app.start_assessment('gen-trainer', pg_temp.pf(), 'Careful generalist', array['https://example.com/me'], 10);
  perform set_config('t.s1', a::text, false);
  select * into r from app.assessment_assignments where id = a;
  if r.origin <> 'self' or r.started_at is null or r.preflight ->> 'confirmed_at' is null or r.due_at < now() + interval '6 days' then raise exception 'FAIL: attempt not recorded as self-started with preflight'; end if;
  if (select status from app.expert_profiles where user_id = app.uid()) <> 'assessment_pending' then raise exception 'FAIL: profile status not updated'; end if;
  raise notice 'PASS: a signed-in candidate starts an assessment after preflight; the profile is created and the attempt is due in 7 days';
end $$;
do $$ begin perform app.start_assessment('fact-check', pg_temp.pf()); raise exception 'FAIL: two open attempts at once';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%in progress%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if;
  raise notice 'PASS: one open attempt at a time'; end $$;

-- ===== drafts =====
do $$ declare t timestamptz; begin
  t := app.save_assessment_draft(current_setting('t.s1')::uuid, '{"p1": "first notes"}'::jsonb, array['https://example.com/x']);
  t := app.save_assessment_draft(current_setting('t.s1')::uuid, '{"p1": "second notes"}'::jsonb, '{}');
  if (select answers ->> 'p1' from app.assessment_drafts where assignment_id = current_setting('t.s1')::uuid) <> 'second notes' then raise exception 'FAIL: draft not saved'; end if;
  raise notice 'PASS: drafts save to the account and overwrite';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000ee02'); set role authenticated;
do $$ begin
  if (select count(*) from app.assessment_drafts) <> 0 then raise exception 'FAIL: another candidate reads a draft'; end if;
  begin perform app.save_assessment_draft(current_setting('t.s1')::uuid, '{"p1": "hijack"}'::jsonb, '{}'); raise exception 'FAIL: another candidate wrote a draft';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: drafts are private to their candidate';
end $$;

-- ===== checked submission =====
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000ee01'); set role authenticated;
do $$ begin perform app.submit_assessment_checked(current_setting('t.s1')::uuid, '{"p1": "x", "p2": "y"}'::jsonb, '{}', '{"own_work": true, "no_confidential": true}'::jsonb, '{"ok": false}'::jsonb);
  raise exception 'FAIL: submitted with failing checks';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: a submission with failing hard checks is refused'; end $$;
do $$ declare s uuid; begin
  s := app.submit_assessment_checked(current_setting('t.s1')::uuid, '{"p1": "Response B: four bullets", "p2": "My example"}'::jsonb, '{}', '{"own_work": true, "no_confidential": true}'::jsonb, '{"ok": true, "flags": [{"id": "short_part"}]}'::jsonb);
  if (select checks -> 'flags' -> 0 ->> 'id' from app.submissions where id = s) <> 'short_part' then raise exception 'FAIL: checks not stored'; end if;
  if exists (select 1 from app.assessment_drafts where assignment_id = current_setting('t.s1')::uuid) then raise exception 'FAIL: draft kept after submission'; end if;
  begin perform app.save_assessment_draft(current_setting('t.s1')::uuid, '{"p1": "late"}'::jsonb, '{}'); raise exception 'FAIL: draft saved after submission';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  raise notice 'PASS: a checked submission stores its checks and clears the draft; drafts close at submission';
end $$;
do $$ begin perform app.store_submission_hint(current_setting('t.s1')::uuid, '{"found": 9}'::jsonb); raise exception 'FAIL: a candidate stored a key hint';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS: only the server can store answer-key hints'; end $$;

-- admin-set assessment: preflight on opening, then submit
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000aa01'); set role authenticated;
do $$ declare a uuid; begin
  a := app.assign_assessment('00000000-0000-0000-0000-00000000ee02', (select id from app.assessment_templates where code = 'contract-analysis'));
  perform set_config('t.s2', a::text, false);
  perform app.assign_reviewers(current_setting('t.s1')::uuid, '00000000-0000-0000-0000-00000000bb01', '00000000-0000-0000-0000-00000000bb02');
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000ee02'); set role authenticated;
do $$ begin perform app.submit_assessment_checked(current_setting('t.s2')::uuid, '{"p1": "a", "p2": "b"}'::jsonb, '{}', '{"own_work": true, "no_confidential": true}'::jsonb, '{"ok": true}'::jsonb);
  raise exception 'FAIL: submitted an admin-set assessment without preflight';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; end $$;
do $$ begin
  perform app.confirm_preflight(current_setting('t.s2')::uuid, pg_temp.pf());
  perform app.submit_assessment_checked(current_setting('t.s2')::uuid, '{"p1": "(a) renews", "p2": "clauses"}'::jsonb, '{}', '{"own_work": true, "no_confidential": true}'::jsonb, '{"ok": true}'::jsonb);
  raise notice 'PASS: an admin-set assessment needs the preflight once, then submits';
end $$;

-- ===== answer-key hints: hidden from candidates; reviewers see them only after scoring =====
reset role;
select app.store_submission_hint(current_setting('t.s1')::uuid, '{"found": 7, "of": 9, "suggested": 3}'::jsonb);
select pg_temp.act('00000000-0000-0000-0000-00000000ee01'); set role authenticated;
do $$ begin if (select count(*) from app.submission_insights) <> 0 then raise exception 'FAIL: a candidate reads the key hint'; end if; raise notice 'PASS: candidates never see answer-key hints'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000bb01'); set role authenticated;
do $$ declare ra uuid; begin
  if (select count(*) from app.submission_insights) <> 0 then raise exception 'FAIL: a reviewer saw the hint before scoring'; end if;
  select id into ra from app.review_assignments where reviewer_id = app.uid() and assignment_id = current_setting('t.s1')::uuid;
  perform app.save_review(ra, '{"c1": 3, "c2": 3, "c3": 3, "c4": 3, "c5": 3}'::jsonb, '{}'::jsonb, 'pass', true);
  if (select (hint ->> 'found')::int from app.submission_insights where assignment_id = current_setting('t.s1')::uuid) <> 7 then raise exception 'FAIL: reviewer cannot see the hint after scoring'; end if;
  raise notice 'PASS: a reviewer sees the key hint only after submitting their own scores';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000aa01'); set role authenticated;
do $$ begin if (select count(*) from app.submission_insights) <> 1 then raise exception 'FAIL: admin cannot read hints'; end if; raise notice 'PASS: administrators read hints'; end $$;

-- ===== retake rules =====
reset role;
insert into app.decisions(assignment_id, decided_by, outcome, weighted_score, agreement)
  values (current_setting('t.s1')::uuid, '00000000-0000-0000-0000-00000000aa01', 'fail', 2.1, '{}');
update app.assessment_assignments set status = 'decided' where id = current_setting('t.s1')::uuid;
select pg_temp.act('00000000-0000-0000-0000-00000000ee01'); set role authenticated;
do $$ begin perform app.start_assessment('gen-trainer', pg_temp.pf()); raise exception 'FAIL: retook a failed assessment within 90 days';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; if sqlerrm not like '%retake%' then raise exception 'FAIL: wrong error: %', sqlerrm; end if; end $$;
do $$ declare a uuid; begin a := app.start_assessment('fact-check', pg_temp.pf()); perform set_config('t.s3', a::text, false);
  raise notice 'PASS: a failed template waits 90 days; a different assessment can start at once'; end $$;
reset role;
update app.decisions set decided_at = now() - interval '91 days' where assignment_id = current_setting('t.s1')::uuid;
update app.assessment_assignments set status = 'decided' where id = current_setting('t.s3')::uuid;
select pg_temp.act('00000000-0000-0000-0000-00000000ee01'); set role authenticated;
do $$ begin perform app.start_assessment('gen-trainer', pg_temp.pf()); raise notice 'PASS: the retake opens after 90 days'; end $$;

-- ===== invoice payment claims =====
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000cc01'); set role authenticated;
do $$ declare o uuid; p uuid; begin o := app.create_organization('Claimco'); perform set_config('t.org', o::text, false);
  p := app.request_project(o, 'Audit', 'audit'); perform set_config('t.proj', p::text, false); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000aa01'); set role authenticated;
do $$ begin perform app.create_invoice(current_setting('t.org')::uuid, current_setting('t.proj')::uuid, 'CUP-2101', 75000, 'USD');
  perform app.create_invoice(current_setting('t.org')::uuid, current_setting('t.proj')::uuid, 'CUP-2102', 150000, 'USD'); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000cc02'); set role authenticated;
do $$ begin perform app.claim_invoice_payment('CUP-2101', '8AB12345CD678901X'); raise exception 'FAIL: an outsider claimed payment';
exception when others then if sqlerrm like 'FAIL%' then raise; end if;
  if (select count(*) from app.payment_claims) <> 0 then raise exception 'FAIL: an outsider reads claims'; end if;
  raise notice 'PASS: only members of the invoiced organisation can claim or see payment claims'; end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000cc01'); set role authenticated;
do $$ begin
  perform app.claim_invoice_payment('CUP-2101', ' 8ab12345cd678901x ', 'Paid by card through the button');
  begin perform app.claim_invoice_payment('CUP-2101', 'ANOTHER123'); raise exception 'FAIL: two open claims';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.claim_invoice_payment('CUP-2102', 'ab'); raise exception 'FAIL: claim without a usable reference';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform app.confirm_manual_payment('CUP-2101', '8AB12345CD678901X', 75000, 'USD'); raise exception 'FAIL: a client confirmed their own payment';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  if (select reference from app.payment_claims) <> '8AB12345CD678901X' then raise exception 'FAIL: reference not normalised'; end if;
  raise notice 'PASS: a member claims a payment once, with a usable reference, and cannot confirm it';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000aa01'); set role authenticated;
do $$ begin
  begin perform app.confirm_manual_payment('CUP-2101', '8AB12345CD678901X', 70000, 'USD'); raise exception 'FAIL: wrong amount accepted';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.confirm_manual_payment('CUP-2101', '8ab12345cd678901x', 75000, 'USD', 'Checked in PayPal activity');
  if (select status from app.invoices where number = 'CUP-2101') <> 'paid' then raise exception 'FAIL: invoice not paid'; end if;
  if (select status from app.payment_claims where reference = '8AB12345CD678901X') <> 'confirmed' then raise exception 'FAIL: claim not closed'; end if;
  begin perform app.confirm_manual_payment('CUP-2102', '8AB12345CD678901X', 150000, 'USD'); raise exception 'FAIL: one PayPal transaction paid two invoices';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  if not exists (select 1 from app.audit_log where action = 'payment.admin_confirmed' and entity_id = 'CUP-2101' and actor = app.uid()) then raise exception 'FAIL: not audited with the admin''s name'; end if;
  raise notice 'PASS: an administrator records a checked payment once, for the exact amount; the claim closes and the audit log names them';
end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000cc01'); set role authenticated;
do $$ begin perform app.claim_invoice_payment('CUP-2102', 'WRONGREF99'); end $$;
reset role; select pg_temp.act('00000000-0000-0000-0000-00000000aa01'); set role authenticated;
do $$ begin
  begin perform app.reject_payment_claim((select id from app.payment_claims where reference = 'WRONGREF99'), 'no'); raise exception 'FAIL: rejected without a reason';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform app.reject_payment_claim((select id from app.payment_claims where reference = 'WRONGREF99'), 'No PayPal payment with that id');
  if (select status from app.payment_claims where reference = 'WRONGREF99') <> 'rejected' or (select status from app.invoices where number = 'CUP-2102') <> 'issued' then raise exception 'FAIL: rejection wrong'; end if;
  raise notice 'PASS: an administrator rejects a claim with a reason; the invoice stays due';
end $$;
reset role;
select 'ALL 2.1 TESTS PASSED' as result;
do $$ begin raise notice 'ALL 2.1 TESTS PASSED'; end $$;
