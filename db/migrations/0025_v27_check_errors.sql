-- Cupel 2.7: a failed Task Check says why (the checking service's own short message, never the item), so the page and the owner can tell
-- a busy service from a mistake on Cupel's side; the owner's counts list the last few reasons.
create or replace function app.get_task_check(p_id uuid) returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('id', id, 'state', state, 'kind', kind, 'example', example, 'created_at', created_at, 'finished_at', finished_at,
    'result', result, 'failed', state = 'failed', 'error', case when state = 'failed' or (state = 'queued' and attempts > 0) then left(error, 240) end,
    'ahead', case when state = 'queued' then (select count(*) from app.task_checks q where q.state in ('queued', 'running') and q.created_at < c.created_at) end)
  from app.task_checks c where id = p_id and (example is not null or created_at > now() - interval '24 hours')
$$;

create or replace function app.task_check_errors() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('at', created_at, 'error', left(error, 240)) order by created_at desc)
                   from (select created_at, error from app.task_checks where error is not null order by created_at desc limit 5) e), '[]');
end $$;
revoke execute on function app.task_check_errors() from public;
grant execute on function app.task_check_errors() to authenticated;
