-- Cupel 2.5.3: automatic review runs as a queue, so no hand-in waits on a web request.
-- A starter or paid calibration submission is queued when it is handed in. A background run (started by the workspace right after the
-- hand-in, and by a sweep every 5 minutes) takes one item at a time, reads it against the task and its hidden solution, asks the strong
-- model for a second reading when the first one cannot settle it or would send it back, and records the decision. A failed reading is
-- retried (4 tries). Client work is not queued: Cupel reviews it. Work already waiting when this arrives is queued too.

alter table app.task_submissions add column if not exists auto_state text check (auto_state in ('queued', 'running', 'done', 'cupel', 'failed', 'skipped'));
alter table app.task_submissions add column if not exists auto_attempts int not null default 0;
alter table app.task_submissions add column if not exists auto_claimed_at timestamptz;
alter table app.task_submissions add column if not exists auto_error text;
create index if not exists task_submissions_auto on app.task_submissions(auto_state) where auto_state in ('queued', 'running', 'failed');

-- may this submission be reviewed automatically at all? the latest version of a waiting starter or calibration claim, not yet reviewed
create or replace function app.auto_review_candidate(p_submission uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select c.status = 'submitted' and t.kind in ('starter', 'practice') and t.project_id is null
      and s.version = (select max(version) from app.task_submissions where claim_id = c.id)
      and not exists (select 1 from app.task_reviews r where r.submission_id = s.id)
    from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id where s.id = p_submission), false)
$$;

create or replace function app.queue_auto_review(p_submission uuid) returns boolean language plpgsql security definer set search_path = app as $$
begin
  if not app.auto_review_candidate(p_submission) then return false; end if;
  update app.task_submissions set auto_state = 'queued', auto_error = null, auto_attempts = case when auto_state in ('failed', 'cupel', 'skipped') then 0 else auto_attempts end
  where id = p_submission and coalesce(auto_state, '') not in ('queued', 'running', 'done');
  return true;
end $$;

-- the next item for a run: queued, or a run that died (10 minutes), or a failure due for another try (after 4 minutes, at most 4 tries)
create or replace function app.next_auto_review() returns jsonb language plpgsql security definer set search_path = app as $$
declare sid uuid;
begin
  loop
    select s.id into sid from app.task_submissions s
    where (s.auto_state = 'queued' or (s.auto_state = 'running' and s.auto_claimed_at < now() - interval '10 minutes')
           or (s.auto_state = 'failed' and s.auto_attempts < 4 and s.auto_claimed_at < now() - interval '4 minutes'))
    order by s.submitted_at for update skip locked limit 1;
    if sid is null then return null; end if;
    if app.auto_review_candidate(sid) then exit; end if;
    update app.task_submissions set auto_state = 'skipped' where id = sid;   -- decided by hand, superseded or released meanwhile
    sid := null;
  end loop;
  update app.task_submissions set auto_state = 'running', auto_attempts = auto_attempts + 1, auto_claimed_at = now() where id = sid;
  return (select jsonb_build_object('id', s.id, 'kind', t.kind, 'pay_cents', c.pay_cents, 'attempt', s.auto_attempts)
          from app.task_submissions s join app.task_claims c on c.id = s.claim_id join app.paid_tasks t on t.id = c.task_id where s.id = sid);
end $$;

create or replace function app.finish_auto_review(p_submission uuid, p_state text, p_error text default null) returns void language sql security definer set search_path = app as $$
  update app.task_submissions set auto_state = p_state, auto_error = left(p_error, 300) where id = p_submission
$$;

create or replace function app.auto_review_state(p_submission uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('state', s.auto_state, 'attempts', s.auto_attempts,
    'decided', exists (select 1 from app.task_reviews r where r.submission_id = s.id)) from app.task_submissions s where s.id = p_submission
$$;

-- for the owner: work in the queue or that the queue could not decide
create or replace function app.admin_auto_queue() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see the review queue'; end if;
  return coalesce((select jsonb_object_agg(s.id, jsonb_build_object('state', s.auto_state, 'attempts', s.auto_attempts, 'error', s.auto_error, 'at', s.auto_claimed_at))
    from app.task_submissions s where s.auto_state in ('queued', 'running', 'failed', 'cupel')), '{}'::jsonb);
end $$;

-- paid calibration work: a third miss now ends the claim automatically (as on starter tasks) instead of waiting for Cupel
create or replace function app.auto_review_paid(p_submission uuid, p_decision text, p_score int, p_feedback text) returns text
language plpgsql security definer set search_path = app as $$
declare s app.task_submissions; c app.task_claims; t app.paid_tasks; latest int; rounds int; d text := p_decision;
begin
  if not app.auto_review_on('practice') then return 'off'; end if;
  select * into s from app.task_submissions where id = p_submission;
  if s.id is null then raise exception 'submission not found'; end if;
  select * into c from app.task_claims where id = s.claim_id for update;
  select * into t from app.paid_tasks where id = c.task_id;
  if t.kind <> 'practice' or t.project_id is not null or app.work_order_of_task(t.id) is not null then
    raise exception 'only paid calibration tasks are reviewed automatically; client work is reviewed by Cupel';
  end if;
  if c.status <> 'submitted' then return 'not_waiting'; end if;
  select max(version) into latest from app.task_submissions where claim_id = c.id;
  if s.version <> latest then return 'not_latest'; end if;
  if exists (select 1 from app.task_reviews where submission_id = p_submission) then return 'reviewed'; end if;
  if p_decision not in ('accepted', 'changes') then raise exception 'an automatic review accepts or asks for changes'; end if;
  if p_decision = 'accepted' and (p_score is null or p_score not between 3 and 5) then raise exception 'an automatic acceptance needs a score from 3 to 5'; end if;
  if coalesce(length(trim(p_feedback)), 0) < 20 then raise exception 'automatic feedback must say what was checked'; end if;
  select count(*) into rounds from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id where sb.claim_id = c.id and rv.decision = 'changes';
  if d = 'changes' and rounds >= 2 then d := 'rejected'; end if;   -- 2.5.3: a third miss ends the claim and the task goes back to the pool
  insert into app.task_reviews(submission_id, reviewer_id, decision, score, feedback, automatic)
  values (p_submission, null, d, case when d = 'accepted' then p_score end, left(trim(p_feedback) || case when d = 'rejected' then E'\n\nThis was the third version that did not meet the requirements, so this claim has ended and the task is open again.' else '' end, 4000), true);
  if d = 'accepted' then
    update app.task_claims set status = 'accepted', ended_at = now() where id = c.id;
    update app.paid_tasks set status = 'done', updated_at = now() where id = c.task_id;
    insert into app.task_earnings(claim_id, worker_id, amount_cents) values (c.id, c.worker_id, c.pay_cents) on conflict (claim_id) do nothing;
  elsif d = 'changes' then
    update app.task_claims set status = 'changes', due_at = greatest(due_at, now() + interval '72 hours') where id = c.id;
    update app.paid_tasks set status = 'claimed', updated_at = now() where id = c.task_id;
  else
    update app.task_claims set status = 'rejected', ended_at = now() where id = c.id;
    update app.paid_tasks set status = 'open', updated_at = now() where id = c.task_id;
  end if;
  perform app.log('task.auto_reviewed', 'task_submission', p_submission::text, jsonb_build_object('decision', d, 'score', p_score, 'worker', c.worker_id, 'pay_cents', c.pay_cents));
  return d;
end $$;

-- work already waiting for Cupel is queued
update app.task_submissions s set auto_state = 'queued' where app.auto_review_candidate(s.id) and s.auto_state is null;

revoke execute on function app.auto_review_candidate(uuid), app.queue_auto_review(uuid), app.next_auto_review(), app.finish_auto_review(uuid, text, text), app.admin_auto_queue(), app.auto_review_state(uuid) from public;
grant execute on function app.auto_review_candidate(uuid), app.queue_auto_review(uuid), app.next_auto_review(), app.finish_auto_review(uuid, text, text), app.auto_review_state(uuid) to service_role;
grant execute on function app.admin_auto_queue() to authenticated;
