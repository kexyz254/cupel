-- Cupel 2.9.13: a task going back to the pool no longer breaks Expert work.
-- The 2.9.4 difficulty gate refused every move of a task to 'open' unless the task had resisted the frontier difficulty test (or the owner
-- had recorded a reason). But a task that was already open, then claimed, goes back to 'open' when its claim runs out, when the expert
-- releases it, when Cupel cancels the claim, or when review sends it back. For a task that needs the test and has not passed it (opened
-- before the gate, or before it was marked as needing the test), the refusal was raised inside app.expire_task_claims(), which runs first in
-- the task pool, claiming, an expert's own work, handing in, and the admin boards. One overdue claim on such a task made all of them fail
-- for everyone: "this task must resist the frontier difficulty test before it opens".
-- 1. The gate holds when a task opens (from a draft, or a closed task opened again), not when it goes back to the pool from claimed, in
--    review or done.
-- 2. Expiring claims can no longer take everything down: a claim that cannot be expired stays as it is and is logged, once a day.

create or replace function app.guard_difficulty_gate() returns trigger language plpgsql security definer set search_path = app as $$
begin
  if new.status <> 'open' or not new.difficulty_required or new.difficulty_override is not null then return new; end if;
  if tg_op = 'UPDATE' and old.status in ('open', 'claimed', 'in_review', 'done') then return new; end if;   -- already open, or back to the pool
  if coalesce((select difficulty_gate from app.task_settings where id), true) and not app.difficulty_cleared(new.id) then
    raise exception 'this task must resist the frontier difficulty test before it opens: run the test, or record why it opens anyway';
  end if;
  return new;
end $$;

create or replace function app.expire_task_claims() returns int language plpgsql security definer set search_path = app as $$
declare n int := 0; c record;
begin
  for c in select id, task_id from app.task_claims where status in ('active', 'changes') and due_at < now() for update loop
    begin
      update app.task_claims set status = 'expired', ended_at = now(), end_note = 'Time allowed ran out' where id = c.id;
      update app.paid_tasks set status = 'open', updated_at = now() where id = c.task_id and status = 'claimed';
      perform app.log('task.claim_expired', 'task_claim', c.id::text, '{}');
      n := n + 1;
    exception when others then
      -- one claim that cannot be expired must not stop the pool, claiming, hand-ins and the boards for everyone
      if not exists (select 1 from app.audit_log where action = 'task.claim_expire_failed' and entity_id = c.id::text and at > now() - interval '1 day') then
        perform app.log('task.claim_expire_failed', 'task_claim', c.id::text, jsonb_build_object('task', c.task_id, 'error', left(sqlerrm, 300)));
      end if;
    end;
  end loop;
  return n;
end $$;
