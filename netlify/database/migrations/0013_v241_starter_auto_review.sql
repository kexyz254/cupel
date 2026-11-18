-- Cupel 2.4.1: starter tasks are reviewed automatically, so a learner gets the result straight away.
-- When a starter task is handed in, the server reads it with the model (the same reading as the full check) and, if the
-- reading is sure, records the decision here: accepted with the model's score when every requirement is met, or sent
-- back for changes (72 hours) with what to fix. A third miss on the same attempt ends it (the person can take the task
-- again). A reading that is unsure, failed, or that the learner argued with is left for Cupel to review by hand.
-- Every automatic decision is listed for the owner, who can overturn an acceptance; a passport earned through starter
-- tasks that no longer qualifies is then revoked.

alter table app.task_settings add column if not exists starter_auto_review boolean not null default true;

alter table app.task_reviews alter column reviewer_id drop not null;
alter table app.task_reviews add column if not exists automatic boolean not null default false;
alter table app.task_reviews add column if not exists overturned_at timestamptz;
alter table app.task_reviews drop constraint if exists task_reviews_who;
alter table app.task_reviews add constraint task_reviews_who check (reviewer_id is not null or automatic);

-- called by the server (service role) right after a starter task is handed in
create or replace function app.auto_review_starter(p_submission uuid, p_decision text, p_score int, p_feedback text) returns text
language plpgsql security definer set search_path = app as $$
declare s app.task_submissions; c app.task_claims; t app.paid_tasks; latest int; rounds int; d text := p_decision; sc int := p_score;
begin
  if not (select starter_auto_review from app.task_settings limit 1) then return 'off'; end if;
  select * into s from app.task_submissions where id = p_submission;
  if s.id is null then raise exception 'submission not found'; end if;
  select * into c from app.task_claims where id = s.claim_id for update;
  select * into t from app.paid_tasks where id = c.task_id;
  if t.kind <> 'starter' then raise exception 'only starter tasks are reviewed automatically'; end if;
  if c.status <> 'submitted' then return 'not_waiting'; end if;
  select max(version) into latest from app.task_submissions where claim_id = c.id;
  if s.version <> latest then return 'not_latest'; end if;
  if exists (select 1 from app.task_reviews where submission_id = p_submission) then return 'reviewed'; end if;
  if d not in ('accepted', 'changes') then raise exception 'an automatic review accepts or asks for changes'; end if;
  if d = 'accepted' and (sc is null or sc not between 3 and 5) then raise exception 'an automatic acceptance needs a score from 3 to 5'; end if;
  if coalesce(length(trim(p_feedback)), 0) < 20 then raise exception 'automatic feedback must say what was checked'; end if;
  select count(*) into rounds from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id where sb.claim_id = c.id and rv.decision = 'changes';
  if d = 'changes' and rounds >= 2 then d := 'rejected'; end if;
  if d <> 'accepted' then sc := null; end if;
  insert into app.task_reviews(submission_id, reviewer_id, decision, score, feedback, automatic)
  values (p_submission, null, d, sc, left(trim(p_feedback) || case when d = 'rejected' then E'\n\nThis was the third version that did not meet the requirements, so this attempt has ended. You can take the task again from Starter tasks.' else '' end, 4000), true);
  if d = 'accepted' then
    update app.task_claims set status = 'accepted', ended_at = now() where id = c.id;   -- the starter passport trigger runs here
  elsif d = 'changes' then
    update app.task_claims set status = 'changes', due_at = greatest(due_at, now() + interval '72 hours') where id = c.id;
  else
    update app.task_claims set status = 'rejected', ended_at = now() where id = c.id;
  end if;
  perform app.log('task.auto_reviewed', 'task_submission', p_submission::text, jsonb_build_object('decision', d, 'score', sc, 'worker', c.worker_id));
  return d;
end $$;

-- the owner's list of automatic decisions (newest first)
create or replace function app.admin_auto_reviews(p_limit int default 40) returns jsonb
language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see automatic reviews'; end if;
  return coalesce((select jsonb_agg(x order by x->>'decided_at' desc) from (
    select jsonb_build_object('review_id', rv.id, 'submission_id', sb.id, 'version', sb.version, 'decision', rv.decision, 'score', rv.score,
      'feedback', rv.feedback, 'decided_at', rv.decided_at, 'overturned_at', rv.overturned_at,
      'task', jsonb_build_object('code', t.code, 'title', t.title, 'domain', d.name),
      'worker', jsonb_build_object('name', pr.full_name, 'email', pr.email),
      'passport', (select jsonb_build_object('code', p.public_code, 'status', p.status) from app.passports p
                    where p.expert_id = c.worker_id and p.domain_id = t.domain_id and p.basis = 'starter_tasks' order by p.issued_at desc limit 1)) as x
    from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id join app.task_claims c on c.id = sb.claim_id
    join app.paid_tasks t on t.id = c.task_id join app.domains d on d.id = t.domain_id join app.profiles pr on pr.id = c.worker_id
    where rv.automatic or rv.overturned_at is not null
    order by rv.decided_at desc limit greatest(1, least(coalesce(p_limit, 40), 200))) q), '[]'::jsonb);
end $$;

-- the owner overturns an automatic acceptance: the work is marked not accepted, and a passport earned through starter
-- tasks in that field that no longer qualifies is revoked
create or replace function app.overturn_auto_review(p_review uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = app as $$
declare rv app.task_reviews; c app.task_claims; t app.paid_tasks; s app.task_settings; n int; av numeric; revoked int := 0;
begin
  if not app.is_admin() then raise exception 'only an administrator can overturn a review'; end if;
  if coalesce(length(trim(p_reason)), 0) < 10 then raise exception 'write the reason the learner will read (at least 10 characters)'; end if;
  select * into rv from app.task_reviews where id = p_review for update;
  if rv.id is null then raise exception 'review not found'; end if;
  if not rv.automatic or rv.decision <> 'accepted' then raise exception 'only an automatic acceptance can be overturned'; end if;
  select c2.* into c from app.task_claims c2 join app.task_submissions sb on sb.claim_id = c2.id where sb.id = rv.submission_id for update of c2;
  select * into t from app.paid_tasks where id = c.task_id;
  select * into s from app.task_settings limit 1;
  update app.task_reviews set decision = 'rejected', score = null, automatic = false, reviewer_id = app.uid(), overturned_at = now(),
    feedback = left(feedback || E'\n\nOverturned on review by Cupel: ' || trim(p_reason), 4000) where id = rv.id;
  update app.task_claims set status = 'rejected', ended_at = coalesce(ended_at, now()) where id = c.id;
  -- does the learner still qualify in this field?
  select count(*), avg(r.score) into n, av from app.task_claims c3 join app.paid_tasks x on x.id = c3.task_id and x.kind = 'starter' and x.domain_id = t.domain_id
  join lateral (select r2.score from app.task_reviews r2 join app.task_submissions sb on sb.id = r2.submission_id where sb.claim_id = c3.id and r2.decision = 'accepted' order by r2.decided_at desc limit 1) r on true
  where c3.worker_id = c.worker_id and c3.status = 'accepted' and r.score >= s.starter_min_score;
  if coalesce(n, 0) < s.starter_needed or coalesce(av, 0) < s.starter_min_avg then
    update app.passports set status = 'revoked', status_reason = 'A starter task it was based on was overturned on review by Cupel'
    where expert_id = c.worker_id and domain_id = t.domain_id and basis = 'starter_tasks' and status = 'active';
    get diagnostics revoked = row_count;
  end if;
  perform app.log('task.review_overturned', 'task_review', rv.id::text, jsonb_build_object('worker', c.worker_id, 'passports_revoked', revoked));
  return jsonb_build_object('passports_revoked', revoked);
end $$;

revoke execute on function app.auto_review_starter(uuid, text, int, text), app.admin_auto_reviews(int), app.overturn_auto_review(uuid, text) from public;
grant execute on function app.auto_review_starter(uuid, text, int, text) to service_role;
grant execute on function app.admin_auto_reviews(int), app.overturn_auto_review(uuid, text) to authenticated;

-- the owner switches automatic review of starter work on or off
create or replace function app.set_starter_auto_review(p_on boolean) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change task settings'; end if;
  update app.task_settings set starter_auto_review = coalesce(p_on, true);
  perform app.log('task.settings', 'task_settings', 'starter_auto_review', jsonb_build_object('on', coalesce(p_on, true)));
end $$;
create or replace function app.starter_auto_review_on() returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select starter_auto_review from app.task_settings limit 1), true)
$$;
revoke execute on function app.set_starter_auto_review(boolean), app.starter_auto_review_on() from public;
grant execute on function app.set_starter_auto_review(boolean), app.starter_auto_review_on() to authenticated;
grant execute on function app.starter_auto_review_on() to service_role;
