-- Cupel 2.9.3: every task is global. Six tasks that had a local setting are replaced by global versions (seed 0037) and retired here:
-- S-0010 -> S-0022, S-0013 -> S-0023, S-0016 -> S-0024, S-0017 -> S-0025 (starter tasks) and C-0002 -> C-0005, C-0003 -> C-0006 (paid
-- calibration drafts). Retiring follows 2.5: nobody new can take a retired task; work already started can finish.
-- A retired task linked to its replacement (replaced_by) still counts toward a starter passport, so accepted work and work in progress
-- keep their value; the original and its replacement are one task family, counted once (the better score), so nobody gets credit twice.

alter table app.paid_tasks add column if not exists replaced_by uuid references app.paid_tasks(id);

with m(old_code, new_code) as (values ('S-0010', 'S-0022'), ('S-0013', 'S-0023'), ('S-0016', 'S-0024'), ('S-0017', 'S-0025'), ('C-0002', 'C-0005'), ('C-0003', 'C-0006')),
     done as (
       update app.paid_tasks o set replaced_by = n.id, retired_at = coalesce(o.retired_at, now()),
         status = case when o.status in ('open', 'draft') then 'closed' else o.status end, updated_at = now()
       from m join app.paid_tasks n on n.code = m.new_code
       where o.code = m.old_code and o.project_id is null and o.replaced_by is null
       returning o.code, n.code as new_code)
insert into app.audit_log(actor, action, entity, entity_id, detail)
select null, 'task.replaced_by_global', 'paid_task', code, jsonb_build_object('replacement', new_code) from done;

-- the qualifying starter work of one person in one field: current tasks and retired tasks that were replaced, one per task family
create or replace function app.starter_qualifying(p_user uuid, p_domain text, p_min_score int)
returns table (n int, av numeric, ids text[]) language sql stable security definer set search_path = app as $$
  with acc as (
    select coalesce(x.replaced_by, x.id) fam, max(r.score) score, min(x.code) code
    from app.task_claims c join app.paid_tasks x on x.id = c.task_id and x.kind = 'starter' and x.domain_id = p_domain and (x.retired_at is null or x.replaced_by is not null)
    join lateral (select rv.score from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id where sb.claim_id = c.id and rv.decision = 'accepted' order by rv.decided_at desc limit 1) r on true
    where c.worker_id = p_user and c.status = 'accepted' and r.score >= p_min_score
    group by 1)
  select count(*)::int, avg(score), coalesce(array_agg(code order by code), '{}') from acc
$$;

create or replace function app.starter_progress(p_user uuid) returns jsonb language sql stable security definer set search_path = app as $$
  with s as (select * from app.task_settings where id),
       acc as (select t.domain_id, coalesce(t.replaced_by, t.id) fam, max(r.score) score
               from app.task_claims c join app.paid_tasks t on t.id = c.task_id and t.kind = 'starter' and (t.retired_at is null or t.replaced_by is not null)
               join lateral (select rv.score from app.task_reviews rv join app.task_submissions sb on sb.id = rv.submission_id
                             where sb.claim_id = c.id and rv.decision = 'accepted' order by rv.decided_at desc limit 1) r on true
               where c.worker_id = p_user and c.status = 'accepted'
               group by 1, 2),
       doms as (select distinct domain_id from app.paid_tasks where kind = 'starter' and status = 'open' union select domain_id from acc)
  select coalesce(jsonb_agg(jsonb_build_object('domain_id', d.domain_id, 'domain', (select name from app.domains where id = d.domain_id),
      'accepted', (select count(*) from acc where acc.domain_id = d.domain_id),
      'qualifying', (select count(*) from acc, s where acc.domain_id = d.domain_id and acc.score >= s.starter_min_score),
      'avg_score', (select round(avg(score), 2) from acc where acc.domain_id = d.domain_id),
      'needed', (select starter_needed from s), 'min_avg', (select starter_min_avg from s), 'min_score', (select starter_min_score from s),
      'open_tasks', (select count(*) from app.paid_tasks t where t.kind = 'starter' and t.status = 'open' and t.domain_id = d.domain_id),
      'passport', (select public_code from app.passports p where p.expert_id = p_user and p.domain_id = d.domain_id and p.status = 'active' and p.expires_at > now() order by p.issued_at desc limit 1))
    order by d.domain_id), '[]')
  from doms d
$$;

create or replace function app.on_starter_accepted() returns trigger language plpgsql security definer set search_path = app as $$
declare t app.paid_tasks; s app.task_settings; n int; av numeric; code text; ids text[];
begin
  if new.status <> 'accepted' or old.status = 'accepted' then return new; end if;
  select * into t from app.paid_tasks where id = new.task_id;
  if t.kind <> 'starter' or (t.retired_at is not null and t.replaced_by is null) then return new; end if;
  if exists (select 1 from app.passports where expert_id = new.worker_id and domain_id = t.domain_id and status = 'active' and expires_at > now()) then return new; end if;
  select * into s from app.task_settings where id;
  select q.n, q.av, q.ids into n, av, ids from app.starter_qualifying(new.worker_id, t.domain_id, s.starter_min_score) q;
  if n < s.starter_needed or av < s.starter_min_avg then return new; end if;
  insert into app.expert_profiles(user_id, headline, status) values (new.worker_id, 'Verified through reviewed starter work', 'verified')
  on conflict (user_id) do update set status = case when app.expert_profiles.status in ('suspended') then app.expert_profiles.status else 'verified' end;
  loop
    code := 'CP-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 10));
    exit when not exists (select 1 from app.passports where public_code = code);
  end loop;
  insert into app.passports(public_code, expert_id, domain_id, assignment_id, weighted_score, level, expires_at, basis, basis_detail)
  values (code, new.worker_id, t.domain_id, null, round(av - 1, 3), 'verified', now() + interval '1 year', 'starter_tasks',
          jsonb_build_object('tasks', ids, 'count', n, 'avg_score', round(av, 2)));
  perform app.log('passport.issued_by_starter_tasks', 'passport', code, jsonb_build_object('expert', new.worker_id, 'domain', t.domain_id, 'tasks', ids, 'avg_score', round(av, 2)));
  return new;
end $$;

revoke execute on function app.starter_qualifying(uuid, text, int) from public;
grant execute on function app.starter_qualifying(uuid, text, int) to service_role;
