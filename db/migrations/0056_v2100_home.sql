-- Cupel 2.10: what the Overview shows first. For everyone: the two task offers with where their own tasks stand, their ideas, open expert work and
-- their money. For an administrator: what is waiting for Cupel's answer across the inboxes.
create or replace function app.my_home() returns jsonb language sql stable security definer set search_path = app as $$
  select jsonb_build_object('purpose', (select purpose from app.screening_answers where user_id = app.uid()),
    'science', jsonb_build_object('on', s.intake_on, 'pay_cents', s.intake_pay_cents, 'bonus_cents', s.intake_bonus_cents, 'bonus_every', s.intake_bonus_every,
      'open', (select count(*) from app.intake_tasks t where t.contributor_id = app.uid() and t.status in ('submitted', 'in_review', 'verified')),
      'back', (select coalesce(jsonb_agg(jsonb_build_object('code', t.code, 'name', coalesce(t.summary ->> 'name', ''), 'status', t.status) order by t.updated_at desc), '[]'::jsonb) from app.intake_tasks t where t.contributor_id = app.uid() and t.status in ('returned', 'too_easy')),
      'accepted', (select count(*) from app.intake_tasks t where t.contributor_id = app.uid() and t.status = 'accepted')),
    'secure', jsonb_build_object('on', s.secure_on and exists (select 1 from app.secure_kit), 'pay_cents', s.secure_pay_cents,
      'open', (select count(*) from app.secure_tasks t where t.contributor_id = app.uid() and t.status in ('submitted', 'in_review', 'in_range')),
      'back', (select coalesce(jsonb_agg(jsonb_build_object('code', t.code, 'name', coalesce(t.summary ->> 'name', ''), 'status', t.status) order by t.updated_at desc), '[]'::jsonb) from app.secure_tasks t where t.contributor_id = app.uid() and t.status in ('returned', 'too_easy', 'unworkable')),
      'accepted', (select count(*) from app.secure_tasks t where t.contributor_id = app.uid() and t.status = 'accepted')),
    'ideas', jsonb_build_object('on', s.idea_on,
      'waiting', (select count(*) from app.task_ideas i where i.user_id = app.uid() and i.status = 'new'),
      'answers', (select coalesce(jsonb_agg(jsonb_build_object('code', i.code, 'title', i.title, 'status', i.status, 'lane', i.lane) order by i.decided_at desc), '[]'::jsonb) from app.task_ideas i where i.user_id = app.uid() and i.status in ('go', 'change', 'no') and i.seen_at is null)),
    'work', jsonb_build_object('starters', (select count(*) from app.paid_tasks t where t.status = 'open' and t.kind = 'starter'),
      'paid', (select count(*) from app.paid_tasks t where t.status = 'open' and t.kind <> 'starter'
        and (app.has_role('lead') or exists (select 1 from app.passports p where p.expert_id = app.uid() and p.status = 'active' and p.expires_at > now() and (p.domain_id = t.domain_id or p.domain_id = any(t.also_open_to)))))),
    'money', app.account_money(app.uid()))
  from app.task_settings s where s.id and app.uid() is not null
$$;

create or replace function app.admin_home() returns jsonb language plpgsql stable security definer set search_path = app as $$
begin
  if not app.is_admin() then raise exception 'only an administrator can see this'; end if;
  return jsonb_build_object(
    'science', (select count(*) from app.intake_tasks where status in ('submitted', 'in_review', 'verified', 'too_easy')),
    'secure', (select count(*) from app.secure_tasks where status in ('submitted', 'in_review', 'in_range', 'too_easy', 'unworkable')),
    'ideas', (select count(*) from app.task_ideas where status = 'new'),
    'support', (select count(*) from app.support_threads t where t.last_user_at > coalesce(t.last_team_at, '-infinity'::timestamptz) and t.done_at is null),
    'screening', (select count(*) from app.screening_answers where read_at is null),
    'payouts', (select count(*) from app.task_payouts where status = 'requested'), 'payout_cents', (select coalesce(sum(amount_cents), 0) from app.task_payouts where status = 'requested'),
    'people', (select count(*) from app.profiles p left join app.accounts a on a.user_id = p.id where coalesce(a.status, 'active') <> 'deleted'),
    'suspended', (select count(*) from app.accounts where status = 'suspended'),
    'joined_7d', (select count(*) from app.profiles p left join app.accounts a on a.user_id = p.id where p.created_at > now() - interval '7 days' and coalesce(a.status, 'active') <> 'deleted'),
    'active_7d', (select count(*) from app.accounts where last_seen_at > now() - interval '7 days'));
end $$;
revoke all on function app.my_home(), app.admin_home() from public, anon, authenticated;
grant execute on function app.my_home(), app.admin_home() to authenticated;
