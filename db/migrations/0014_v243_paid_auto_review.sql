-- Cupel 2.4.3: paid calibration tasks are reviewed automatically too. Client work (tasks in a business order or a
-- client project) is always reviewed by Cupel. The bar is stricter than for starter work (the server only asks to accept
-- when every requirement is met and the model is highly confident). Accepted work records its pay at once (the owner
-- still sends every payout himself). Work that misses is sent back for changes at most twice automatically; after that,
-- and whenever the reading is not sure, Cupel decides. The owner can overturn an automatic acceptance while its pay is
-- not yet in a payout request: the pay is cancelled and the task opens again.

alter table app.task_settings add column if not exists paid_auto_review boolean not null default true;

create or replace function app.auto_review_on(p_kind text) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select case when p_kind = 'starter' then starter_auto_review when p_kind = 'practice' then paid_auto_review else false end from app.task_settings limit 1), false)
$$;

create or replace function app.set_auto_review(p_kind text, p_on boolean) returns void language plpgsql security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can change task settings'; end if;
  if p_kind = 'starter' then update app.task_settings set starter_auto_review = coalesce(p_on, true);
  elsif p_kind = 'practice' then update app.task_settings set paid_auto_review = coalesce(p_on, true);
  else raise exception 'automatic review is for starter or paid calibration tasks'; end if;
  perform app.log('task.settings', 'task_settings', p_kind || '_auto_review', jsonb_build_object('on', coalesce(p_on, true)));
end $$;

-- called by the server (service role) right after a paid calibration task is handed in
create or replace function app.auto_review_paid(p_submission uuid, p_decision text, p_score int, p_feedback text) returns text
language plpgsql security definer set search_path = app as $$
declare s app.task_submissions; c app.task_claims; t app.paid_tasks; latest int; rounds int;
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
  if p_decision = 'changes' and rounds >= 2 then return 'cupel'; end if;   -- a third miss on paid work: Cupel decides
  insert into app.task_reviews(submission_id, reviewer_id, decision, score, feedback, automatic)
  values (p_submission, null, p_decision, case when p_decision = 'accepted' then p_score end, left(trim(p_feedback), 4000), true);
  if p_decision = 'accepted' then
    update app.task_claims set status = 'accepted', ended_at = now() where id = c.id;
    update app.paid_tasks set status = 'done', updated_at = now() where id = c.task_id;
    insert into app.task_earnings(claim_id, worker_id, amount_cents) values (c.id, c.worker_id, c.pay_cents) on conflict (claim_id) do nothing;
  else
    update app.task_claims set status = 'changes', due_at = greatest(due_at, now() + interval '72 hours') where id = c.id;
    update app.paid_tasks set status = 'claimed', updated_at = now() where id = c.task_id;
  end if;
  perform app.log('task.auto_reviewed', 'task_submission', p_submission::text, jsonb_build_object('decision', p_decision, 'score', p_score, 'worker', c.worker_id, 'pay_cents', c.pay_cents));
  return p_decision;
end $$;

-- the owner's list of automatic decisions, now with the kind of task and the pay
create or replace function app.admin_auto_reviews(p_limit int default 40) returns jsonb
language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see automatic reviews'; end if;
  return coalesce((select jsonb_agg(x order by x->>'decided_at' desc) from (
    select jsonb_build_object('review_id', rv.id, 'submission_id', sb.id, 'version', sb.version, 'decision', rv.decision, 'score', rv.score,
      'feedback', rv.feedback, 'decided_at', rv.decided_at, 'overturned_at', rv.overturned_at, 'kind', t.kind, 'pay_cents', c.pay_cents,
      'pay', (select jsonb_build_object('status', e.status, 'in_payout', e.payout_id is not null) from app.task_earnings e where e.claim_id = c.id),
      'task', jsonb_build_object('code', t.code, 'title', t.title, 'domain', d.name),
      'worker', jsonb_build_object('name', pr.full_name, 'email', pr.email),
      'passport', (select jsonb_build_object('code', p.public_code, 'status', p.status) from app.passports p
                    where p.expert_id = c.worker_id and p.domain_id = t.domain_id and p.basis = 'starter_tasks' and t.kind = 'starter' order by p.issued_at desc limit 1)) as x
    from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id join app.task_claims c on c.id = sb.claim_id
    join app.paid_tasks t on t.id = c.task_id join app.domains d on d.id = t.domain_id join app.profiles pr on pr.id = c.worker_id
    where rv.automatic or rv.overturned_at is not null
    order by rv.decided_at desc limit greatest(1, least(coalesce(p_limit, 40), 200))) q), '[]'::jsonb);
end $$;

-- overturning: starter work as in 2.4.1; paid work only while its pay is not in a payout request (the pay is cancelled
-- and the task opens again)
create or replace function app.overturn_auto_review(p_review uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = app as $$
declare rv app.task_reviews; c app.task_claims; t app.paid_tasks; s app.task_settings; e app.task_earnings; n int; av numeric; revoked int := 0; cancelled int := 0;
begin
  if not app.is_admin() then raise exception 'only an administrator can overturn a review'; end if;
  if coalesce(length(trim(p_reason)), 0) < 10 then raise exception 'write the reason the expert will read (at least 10 characters)'; end if;
  select * into rv from app.task_reviews where id = p_review for update;
  if rv.id is null then raise exception 'review not found'; end if;
  if not rv.automatic or rv.decision <> 'accepted' then raise exception 'only an automatic acceptance can be overturned'; end if;
  select c2.* into c from app.task_claims c2 join app.task_submissions sb on sb.claim_id = c2.id where sb.id = rv.submission_id for update of c2;
  select * into t from app.paid_tasks where id = c.task_id;
  select * into s from app.task_settings limit 1;
  if t.kind <> 'starter' then
    select * into e from app.task_earnings where claim_id = c.id for update;
    if e.id is not null and e.payout_id is not null then raise exception 'this pay is already in a payout request: settle it with the expert before overturning'; end if;
    if e.id is not null then update app.task_earnings set status = 'cancelled' where id = e.id; cancelled := e.amount_cents; end if;
  end if;
  update app.task_reviews set decision = 'rejected', score = null, automatic = false, reviewer_id = app.uid(), overturned_at = now(),
    feedback = left(feedback || E'\n\nOverturned on review by Cupel: ' || trim(p_reason), 4000) where id = rv.id;
  update app.task_claims set status = 'rejected', ended_at = coalesce(ended_at, now()) where id = c.id;
  if t.kind = 'starter' then
    select count(*), avg(r.score) into n, av from app.task_claims c3 join app.paid_tasks x on x.id = c3.task_id and x.kind = 'starter' and x.domain_id = t.domain_id
    join lateral (select r2.score from app.task_reviews r2 join app.task_submissions sb on sb.id = r2.submission_id where sb.claim_id = c3.id and r2.decision = 'accepted' order by r2.decided_at desc limit 1) r on true
    where c3.worker_id = c.worker_id and c3.status = 'accepted' and r.score >= s.starter_min_score;
    if coalesce(n, 0) < s.starter_needed or coalesce(av, 0) < s.starter_min_avg then
      update app.passports set status = 'revoked', status_reason = 'A starter task it was based on was overturned on review by Cupel'
      where expert_id = c.worker_id and domain_id = t.domain_id and basis = 'starter_tasks' and status = 'active';
      get diagnostics revoked = row_count;
    end if;
  else
    update app.paid_tasks set status = 'open', updated_at = now() where id = t.id and status = 'done';   -- the task goes back to the pool
  end if;
  perform app.log('task.review_overturned', 'task_review', rv.id::text, jsonb_build_object('worker', c.worker_id, 'passports_revoked', revoked, 'pay_cancelled_cents', cancelled));
  return jsonb_build_object('passports_revoked', revoked, 'pay_cancelled_cents', cancelled);
end $$;

-- the monthly budget no longer counts pay that was cancelled
create or replace function app.task_budget() returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       r as (select coalesce(sum(pay_cents), 0)::int as reserved from app.task_claims where status in ('active', 'submitted', 'changes') and from_budget),
       e as (select coalesce(sum(x.amount_cents), 0)::int as earned from app.task_earnings x join app.task_claims c on c.id = x.claim_id where x.earned_at >= app.task_month_start() and c.from_budget and x.status <> 'cancelled')
  select jsonb_build_object('limit_cents', s.monthly_budget_cents, 'reserved_cents', r.reserved, 'earned_cents', e.earned,
    'used_cents', r.reserved + e.earned, 'left_cents', greatest(0, s.monthly_budget_cents - r.reserved - e.earned),
    'month', to_char(app.task_month_start() at time zone 'Africa/Nairobi', 'YYYY-MM'), 'min_payout_cents', s.min_payout_cents,
    'max_live_claims', s.max_live_claims)
  from s, r, e
$$;

revoke execute on function app.auto_review_on(text), app.set_auto_review(text, boolean), app.auto_review_paid(uuid, text, int, text) from public;
grant execute on function app.auto_review_on(text) to service_role, authenticated;
grant execute on function app.set_auto_review(text, boolean) to authenticated;
grant execute on function app.auto_review_paid(uuid, text, int, text) to service_role;
