-- Cupel 2.1: self-started assessments with preflight, drafts kept with the account, automated checks on submissions,
-- payment claims and administrator-confirmed payments for invoices paid through the PayPal button.
-- Additive only: no existing column, function signature or row is removed.

-- ---------- assessment attempts ----------
alter table app.assessment_assignments add column if not exists origin text not null default 'admin';
alter table app.assessment_assignments drop constraint if exists assessment_assignments_origin_check;
alter table app.assessment_assignments add constraint assessment_assignments_origin_check check (origin in ('admin', 'self'));
alter table app.assessment_assignments add column if not exists preflight jsonb;          -- what the candidate confirmed, with server time
alter table app.assessment_assignments add column if not exists started_at timestamptz;
alter table app.submissions add column if not exists checks jsonb not null default '{}';    -- automated checks (no answer-key content)

-- answer-key hints live apart from submissions: candidates can read their submission, never anything derived from the key
create table if not exists app.submission_insights (
  assignment_id uuid primary key references app.assessment_assignments(id) on delete cascade,
  hint jsonb not null default '{}',
  computed_at timestamptz not null default now()
);
alter table app.submission_insights enable row level security;
drop policy if exists insights_read on app.submission_insights;
-- reviewers see the hint only after submitting their own scores, so it cannot anchor a blind review
create policy insights_read on app.submission_insights for select using (app.is_admin() or app.i_submitted_review(assignment_id));
grant select on app.submission_insights to authenticated;

create table if not exists app.assessment_drafts (
  assignment_id uuid primary key references app.assessment_assignments(id) on delete cascade,
  answers jsonb not null default '{}',
  links text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table app.assessment_drafts enable row level security;
drop policy if exists drafts_own on app.assessment_drafts;
create policy drafts_own on app.assessment_drafts for select using (app.is_my_assignment(assignment_id));
grant select on app.assessment_drafts to authenticated;

-- Start an assessment yourself. Rules: a signed-in user; the template is active and its domain has a designed assessment;
-- every preflight confirmation given; one open attempt at a time; no retake of a template within 90 days of a fail;
-- no retake while holding an active passport from that template.
create or replace function app.start_assessment(p_code text, p_preflight jsonb, p_headline text default null, p_links text[] default null, p_hours int default null)
returns uuid language plpgsql security definer set search_path = app as $$
declare me uuid := app.uid(); tpl app.assessment_templates; dom app.domains; a uuid; last_fail timestamptz; k text;
        required text[] := array['rules_read', 'own_work', 'no_confidential', 'live_call', 'time_ok'];
begin
  if me is null then raise exception 'sign in required'; end if;
  select * into tpl from app.assessment_templates where code = p_code and active;
  if tpl.id is null then raise exception 'that assessment is not available'; end if;
  select * into dom from app.domains where id = tpl.domain_id;
  if dom.readiness = 'configured' then raise exception 'that assessment is not open yet'; end if;
  if jsonb_typeof(p_preflight) <> 'object' then raise exception 'complete the preflight steps first'; end if;
  foreach k in array required loop
    if coalesce((p_preflight ->> k)::boolean, false) is not true then raise exception 'complete the preflight steps first (%)', k; end if;
  end loop;
  -- the expert profile: create it or update its details from the preflight
  if not exists (select 1 from app.expert_profiles where user_id = me) then
    if coalesce(length(trim(p_headline)), 0) < 3 then raise exception 'describe your field in a few words'; end if;
    perform app.apply_as_expert(p_headline, coalesce(p_links, '{}'), p_hours);
  elsif p_headline is not null and length(trim(p_headline)) >= 3 then
    perform app.apply_as_expert(p_headline, coalesce(p_links, (select links from app.expert_profiles where user_id = me)), coalesce(p_hours, (select hours_per_week from app.expert_profiles where user_id = me)));
  end if;
  if exists (select 1 from app.assessment_assignments where expert_id = me and status = 'assigned') then
    raise exception 'you already have an assessment in progress: finish or submit it first';
  end if;
  if exists (select 1 from app.passports p join app.assessment_assignments x on x.id = p.assignment_id
             where p.expert_id = me and x.template_id = tpl.id and p.status = 'active' and p.expires_at > now()) then
    raise exception 'you already hold an active passport for this assessment';
  end if;
  select max(d.decided_at) into last_fail from app.decisions d join app.assessment_assignments x on x.id = d.assignment_id
    where x.expert_id = me and x.template_id = tpl.id and d.outcome = 'fail';
  if last_fail is not null and last_fail > now() - interval '90 days' then
    raise exception 'you can retake this assessment from %', to_char(last_fail + interval '90 days', 'DD Mon YYYY');
  end if;
  insert into app.assessment_assignments(template_id, expert_id, assigned_by, due_at, origin, preflight, started_at)
  values (tpl.id, me, me, now() + interval '7 days', 'self', p_preflight || jsonb_build_object('confirmed_at', now()), now()) returning id into a;
  update app.expert_profiles set status = 'assessment_pending' where user_id = me and status in ('applicant', 'rejected', 'expired');
  perform app.log('assessment.start', 'assignment', a::text, jsonb_build_object('template', tpl.code, 'origin', 'self'));
  return a;
end $$;

-- Admin-set assessments get their preflight when the candidate opens them
create or replace function app.confirm_preflight(p_assignment uuid, p_preflight jsonb) returns void
language plpgsql security definer set search_path = app as $$
declare a app.assessment_assignments; k text; required text[] := array['rules_read', 'own_work', 'no_confidential', 'live_call', 'time_ok'];
begin
  select * into a from app.assessment_assignments where id = p_assignment for update;
  if a.id is null or a.expert_id <> app.uid() then raise exception 'assignment not found'; end if;
  if a.status <> 'assigned' then raise exception 'this assessment has already been submitted'; end if;
  if jsonb_typeof(p_preflight) <> 'object' then raise exception 'complete the preflight steps first'; end if;
  foreach k in array required loop
    if coalesce((p_preflight ->> k)::boolean, false) is not true then raise exception 'complete the preflight steps first (%)', k; end if;
  end loop;
  update app.assessment_assignments set preflight = p_preflight || jsonb_build_object('confirmed_at', now()), started_at = coalesce(started_at, now()) where id = p_assignment;
  perform app.log('assessment.preflight', 'assignment', p_assignment::text, '{}');
end $$;

create or replace function app.save_assessment_draft(p_assignment uuid, p_answers jsonb, p_links text[]) returns timestamptz
language plpgsql security definer set search_path = app as $$
declare a app.assessment_assignments; t timestamptz := now();
begin
  select * into a from app.assessment_assignments where id = p_assignment;
  if a.id is null or a.expert_id <> app.uid() then raise exception 'assignment not found'; end if;
  if a.status <> 'assigned' then raise exception 'this assessment has already been submitted'; end if;
  if jsonb_typeof(p_answers) <> 'object' then raise exception 'answers must be an object keyed by part'; end if;
  insert into app.assessment_drafts(assignment_id, answers, links, updated_at) values (p_assignment, p_answers, coalesce(p_links, '{}'), t)
  on conflict (assignment_id) do update set answers = excluded.answers, links = excluded.links, updated_at = t;
  return t;
end $$;

-- Submitting now needs a confirmed preflight and stores the automated checks; the draft is discarded.
create or replace function app.submit_assessment_checked(p_assignment uuid, p_answers jsonb, p_links text[], p_declarations jsonb, p_checks jsonb) returns uuid
language plpgsql security definer set search_path = app as $$
declare s uuid; a app.assessment_assignments;
begin
  select * into a from app.assessment_assignments where id = p_assignment;
  if a.id is null or a.expert_id <> app.uid() then raise exception 'assignment not found'; end if;
  if a.preflight is null then raise exception 'complete the preflight steps first'; end if;
  if coalesce((p_checks ->> 'ok')::boolean, false) is not true then raise exception 'fix the problems the checks found before submitting'; end if;
  s := app.submit_assessment(p_assignment, p_answers, p_links, p_declarations);
  update app.submissions set checks = coalesce(p_checks, '{}') where id = s;
  delete from app.assessment_drafts where assignment_id = p_assignment;
  return s;
end $$;

-- service role only: the server computes the answer-key hint after submission
create or replace function app.store_submission_hint(p_assignment uuid, p_hint jsonb) returns void
language plpgsql security definer set search_path = app as $$
begin
  insert into app.submission_insights(assignment_id, hint, computed_at) values (p_assignment, coalesce(p_hint, '{}'), now())
  on conflict (assignment_id) do update set hint = excluded.hint, computed_at = excluded.computed_at;
end $$;

-- service role only: what the server needs to compute the hint (the key, and whether the answers duplicate another submission)
create or replace function app.hint_inputs(p_assignment uuid) returns jsonb
language sql stable security definer set search_path = app as $$
  select jsonb_build_object(
    'key', (select k.key from app.assessment_keys k join app.assessment_assignments a on a.template_id = k.template_id where a.id = p_assignment),
    'duplicate_of_another', exists (select 1 from app.submissions s join app.submissions mine on mine.assignment_id = p_assignment
                                    where s.assignment_id <> p_assignment and s.answers = mine.answers))
$$;

-- ---------- invoices paid through the PayPal button ----------
create table if not exists app.payment_claims (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references app.invoices(id),
  claimed_by uuid not null references app.profiles(id),
  reference text not null check (length(reference) between 4 and 80),
  note text not null default '',
  status text not null default 'open' check (status in ('open', 'confirmed', 'rejected')),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid references app.profiles(id)
);
alter table app.payment_claims enable row level security;
drop policy if exists claims_read on app.payment_claims;
create policy claims_read on app.payment_claims for select using (app.is_admin() or exists (select 1 from app.invoices i where i.id = invoice_id and app.is_org_member(i.org_id)));
grant select on app.payment_claims to authenticated;

-- an organisation member says "we paid this invoice through PayPal; here is the transaction id"
create or replace function app.claim_invoice_payment(p_number text, p_reference text, p_note text default '') returns uuid
language plpgsql security definer set search_path = app as $$
declare inv app.invoices; c uuid;
begin
  select * into inv from app.invoices where number = p_number;
  if inv.id is null or not app.is_org_member(inv.org_id) then raise exception 'invoice not found'; end if;
  if inv.status <> 'issued' then raise exception 'this invoice is not awaiting payment'; end if;
  if coalesce(length(trim(p_reference)), 0) < 4 then raise exception 'give the PayPal transaction id from your receipt'; end if;
  if exists (select 1 from app.payment_claims where invoice_id = inv.id and status = 'open') then raise exception 'a payment for this invoice is already waiting for confirmation'; end if;
  insert into app.payment_claims(invoice_id, claimed_by, reference, note) values (inv.id, app.uid(), upper(trim(p_reference)), left(coalesce(p_note, ''), 500)) returning id into c;
  perform app.log('payment.claim', 'invoice', p_number, jsonb_build_object('reference', upper(trim(p_reference))));
  return c;
end $$;

-- an administrator who has found the payment in PayPal records it; the invoice is paid and the claim closed
create or replace function app.confirm_manual_payment(p_number text, p_provider_ref text, p_amount_cents bigint, p_currency text, p_note text default '') returns uuid
language plpgsql security definer set search_path = app as $$
declare inv app.invoices; pay uuid; ref text := upper(trim(p_provider_ref));
begin
  if not app.is_admin() then raise exception 'only an administrator can record a payment'; end if;
  select * into inv from app.invoices where number = p_number for update;
  if inv.id is null then raise exception 'unknown invoice %', p_number; end if;
  if inv.status <> 'issued' then raise exception 'invoice % is not awaiting payment', p_number; end if;
  if coalesce(length(ref), 0) < 4 then raise exception 'give the PayPal transaction id'; end if;
  if p_amount_cents <> inv.amount_cents or p_currency <> inv.currency then raise exception 'payment amount does not match invoice %', p_number; end if;
  if exists (select 1 from app.payments where provider_ref = ref) then raise exception 'that PayPal transaction is already recorded'; end if;
  insert into app.payments(invoice_id, provider, provider_ref, amount_cents, currency, status, raw)
  values (inv.id, 'paypal', ref, p_amount_cents, p_currency, 'verified', jsonb_build_object('source', 'admin_confirmed', 'note', left(coalesce(p_note, ''), 500))) returning id into pay;
  update app.invoices set status = 'paid' where id = inv.id;
  update app.payment_claims set status = 'confirmed', closed_at = now(), closed_by = app.uid() where invoice_id = inv.id and status = 'open';
  update app.unmatched_payments set matched_invoice = p_number where provider_ref = ref and matched_invoice is null;
  perform app.log('payment.admin_confirmed', 'invoice', p_number, jsonb_build_object('provider_ref', ref, 'amount_cents', p_amount_cents));
  return pay;
end $$;

create or replace function app.reject_payment_claim(p_claim uuid, p_reason text) returns void
language plpgsql security definer set search_path = app as $$
declare c app.payment_claims;
begin
  if not app.is_admin() then raise exception 'only an administrator can reject a payment claim'; end if;
  select * into c from app.payment_claims where id = p_claim for update;
  if c.id is null or c.status <> 'open' then raise exception 'that claim is not open'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'say why, so the client can fix it'; end if;
  update app.payment_claims set status = 'rejected', closed_at = now(), closed_by = app.uid(), note = note || case when note = '' then '' else ' | ' end || 'Rejected: ' || left(trim(p_reason), 300) where id = p_claim;
  perform app.log('payment.claim_rejected', 'payment_claim', p_claim::text, jsonb_build_object('reason', left(trim(p_reason), 300)));
end $$;

-- ---------- privileges ----------
revoke execute on function app.start_assessment(text, jsonb, text, text[], int), app.confirm_preflight(uuid, jsonb), app.save_assessment_draft(uuid, jsonb, text[]),
  app.submit_assessment_checked(uuid, jsonb, text[], jsonb, jsonb), app.store_submission_hint(uuid, jsonb), app.claim_invoice_payment(text, text, text),
  app.confirm_manual_payment(text, text, bigint, text, text), app.reject_payment_claim(uuid, text) from public;
grant execute on function app.start_assessment(text, jsonb, text, text[], int), app.confirm_preflight(uuid, jsonb), app.save_assessment_draft(uuid, jsonb, text[]),
  app.submit_assessment_checked(uuid, jsonb, text[], jsonb, jsonb), app.claim_invoice_payment(text, text, text),
  app.confirm_manual_payment(text, text, bigint, text, text), app.reject_payment_claim(uuid, text) to authenticated;
revoke execute on function app.hint_inputs(uuid) from public;
grant execute on function app.store_submission_hint(uuid, jsonb), app.hint_inputs(uuid) to service_role;
-- app.submit_assessment stays callable: the API sends candidates through submit_assessment_checked, and the database
-- tests written for version 1 still exercise the original rules directly.
