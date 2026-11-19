-- Cupel 2.8: how an expert wants to be paid, saved once in their account.
-- A PayPal link (paypal.me/...) or PayPal email, and/or a Kenyan M-PESA number, with one of them as the default. A passport holder saves
-- these before claiming paid work (the API checks) and a payout request uses them unless the expert names another destination.
-- Cupel still pays by hand and records the transaction code; nothing here moves money. Only the person and administrators see the details.

create table if not exists app.payout_details (
  user_id uuid primary key references app.profiles(id) on delete cascade,
  paypal text check (paypal is null or length(paypal) between 5 and 120),
  mpesa text check (mpesa is null or mpesa ~ '^0(7|1)[0-9]{8}$'),
  preferred text not null check (preferred in ('paypal', 'mpesa')),
  updated_at timestamptz not null default now(),
  check ((preferred = 'paypal' and paypal is not null) or (preferred = 'mpesa' and mpesa is not null))
);
alter table app.payout_details enable row level security;
drop policy if exists payout_details_read on app.payout_details;
create policy payout_details_read on app.payout_details for select using (user_id = app.uid() or app.is_admin());
grant select on app.payout_details to authenticated;

-- a PayPal destination: an email address, or a paypal.me link (kept as https://paypal.me/name); null when it is neither
create or replace function app.norm_paypal(p text) returns text language sql immutable as $$
  select case
    when trim(coalesce(p, '')) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then lower(trim(p))
    when trim(coalesce(p, '')) ~* '^(https?://)?(www\.)?paypal\.me/[A-Za-z0-9_.-]{1,40}/?$'
      then 'https://paypal.me/' || (regexp_match(trim(p), '(?i)paypal\.me/([A-Za-z0-9_.-]{1,40})'))[1]
    else null end
$$;
-- a Kenyan M-PESA number as 07XXXXXXXX (or 01...), the form Cupel has always stored; null when it is not one
create or replace function app.norm_mpesa(p text) returns text language sql immutable as $$
  select case when x ~ '^(\+?254|0)(7|1)[0-9]{8}$' then '0' || right(x, 9) else null end
  from (select regexp_replace(coalesce(p, ''), '[\s()-]', '', 'g') x) s
$$;

create or replace function app.set_payout_details(p_paypal text, p_mpesa text, p_preferred text) returns jsonb language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); pp text; mp text; pref text := coalesce(nullif(trim(p_preferred), ''), case when nullif(trim(coalesce(p_paypal, '')), '') is not null then 'paypal' else 'mpesa' end);
begin
  if me is null then raise exception 'sign in required'; end if;
  if nullif(trim(coalesce(p_paypal, '')), '') is not null then
    pp := app.norm_paypal(p_paypal);
    if pp is null then raise exception 'give your PayPal link (paypal.me/yourname) or the email address of your PayPal account'; end if;
  end if;
  if nullif(trim(coalesce(p_mpesa, '')), '') is not null then
    mp := app.norm_mpesa(p_mpesa);
    if mp is null then raise exception 'give a Kenyan M-PESA number such as 0712 345 678'; end if;
  end if;
  if pp is null and mp is null then raise exception 'give a PayPal link or email, or an M-PESA number'; end if;
  if pref not in ('paypal', 'mpesa') then raise exception 'choose PayPal or M-PESA as your default'; end if;
  if (pref = 'paypal' and pp is null) or (pref = 'mpesa' and mp is null) then raise exception 'your default must be one you have filled in'; end if;
  insert into app.payout_details(user_id, paypal, mpesa, preferred, updated_at) values (me, pp, mp, pref, now())
  on conflict (user_id) do update set paypal = excluded.paypal, mpesa = excluded.mpesa, preferred = excluded.preferred, updated_at = now();
  -- the log says what changed, never the details themselves
  perform app.log('payout.details_saved', 'profile', me::text, jsonb_build_object('paypal', pp is not null, 'mpesa', mp is not null, 'preferred', pref));
  return app.my_payout_details();
end $$;

create or replace function app.my_payout_details() returns jsonb language sql stable security definer set search_path = app as $$
  select (select jsonb_build_object('paypal', paypal, 'mpesa', mpesa, 'preferred', preferred, 'updated_at', updated_at) from app.payout_details where user_id = app.uid())
$$;
create or replace function app.has_payout_details(p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select exists (select 1 from app.payout_details where user_id = p_user)
$$;

-- true when this person must save payout details before claiming this task (paid work; starter tasks are free)
create or replace function app.needs_payout_details(p_task uuid, p_user uuid) returns boolean language sql stable security definer set search_path = app as $$
  select coalesce((select kind <> 'starter' from app.paid_tasks where id = p_task), false) and not app.has_payout_details(p_user)
$$;

-- a payout request: the method and destination given, or else the saved default; PayPal links are accepted as well as emails
create or replace function app.request_task_payout(p_method text, p_destination text) returns uuid language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); avail int; minp int; dest text := trim(coalesce(p_destination, '')); m text := p_method; p uuid; saved app.payout_details;
begin
  if me is null then raise exception 'sign in required'; end if;
  perform app.settle_work();
  if dest = '' then
    select * into saved from app.payout_details where user_id = me;
    if saved.user_id is null then raise exception 'add how you want to be paid first (a PayPal link or email, or an M-PESA number)'; end if;
    m := coalesce(nullif(m, ''), saved.preferred);
    dest := case when m = 'paypal' then saved.paypal when m = 'mpesa' then saved.mpesa end;
    if dest is null then raise exception 'you have not saved % details', case when m = 'mpesa' then 'M-PESA' else 'PayPal' end; end if;
  elsif m = 'paypal' then
    dest := app.norm_paypal(dest);
    if dest is null then raise exception 'give your PayPal link (paypal.me/yourname) or the email address of your PayPal account'; end if;
  elsif m = 'mpesa' then
    dest := app.norm_mpesa(dest);
    if dest is null then raise exception 'give a Kenyan M-PESA number such as 0712 345 678'; end if;
  end if;
  if m not in ('paypal', 'mpesa') then raise exception 'choose PayPal or M-PESA'; end if;
  if exists (select 1 from app.task_payouts where worker_id = me and status = 'requested') then raise exception 'you already have a payout waiting'; end if;
  select coalesce(sum(amount_cents), 0) into avail from app.task_earnings where worker_id = me and payout_id is null and status = 'available';
  select min_payout_cents into minp from app.task_settings where id;
  if avail < minp then raise exception 'you can ask for a payout once you have earned at least $%', to_char(minp / 100.0, 'FM999990.00'); end if;
  insert into app.task_payouts(worker_id, amount_cents, method, destination) values (me, avail, m, dest) returning id into p;
  update app.task_earnings set payout_id = p where worker_id = me and payout_id is null and status = 'available';
  perform app.log('task.payout_requested', 'task_payout', p::text, jsonb_build_object('amount_cents', avail, 'method', m));
  return p;
end $$;

revoke execute on function app.set_payout_details(text, text, text), app.my_payout_details(), app.has_payout_details(uuid), app.needs_payout_details(uuid, uuid), app.request_task_payout(text, text) from public;
grant execute on function app.set_payout_details(text, text, text), app.my_payout_details(), app.request_task_payout(text, text) to authenticated;
grant execute on function app.has_payout_details(uuid), app.my_payout_details(), app.needs_payout_details(uuid, uuid) to service_role;
