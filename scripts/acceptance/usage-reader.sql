-- Candidate for a restricted deployment, intentionally outside automatic migrations.
-- A separate operator must verify the existing default grants before provisioning.
-- No login, membership, production credential or Data API exposure is created here.
do $provision$
begin
create role neo_usage_reader nologin nosuperuser nocreatedb nocreaterole
    noinherit noreplication nobypassrls;

  if has_schema_privilege('neo_usage_reader', 'public', 'USAGE')
    or has_schema_privilege('neo_usage_reader', 'auth', 'USAGE') then
    raise exception 'BLOCKED: inherited schema privileges, use an isolated reporting environment';
  end if;


create schema neo_acceptance;
revoke all on schema neo_acceptance from public, anon, authenticated, service_role;
grant usage on schema neo_acceptance to neo_usage_reader;

-- Limit both the rows and columns in the database. No user totals, sessions or IDs.
create view neo_acceptance.jev_daily with (security_barrier=true) as
select day, calls, est_cost_usd
from public.jev_judge_global_usage
where day between (now() at time zone 'UTC')::date - 13 and (now() at time zone 'UTC')::date;
revoke all on neo_acceptance.jev_daily from public, anon, authenticated, service_role;
grant select on neo_acceptance.jev_daily to neo_usage_reader;
end
$provision$;
