-- Cupel 2.9.17: every signed-in account may download the starter kit and submit Secure systems tasks, as in Science task intake. 0049 refused
-- accounts in a business organisation, which also shut out experts who have one. Only a suspended expert account is still refused.
create or replace function app.secure_member(p_user uuid) returns text language sql stable security definer set search_path = app as $$
  select case when p_user is null then 'signed_out'
    when exists (select 1 from app.platform_roles where user_id = p_user and role in ('admin', 'lead')) then 'team'
    when exists (select 1 from app.expert_profiles where user_id = p_user and status = 'suspended') then 'suspended'
    else 'expert' end
$$;
