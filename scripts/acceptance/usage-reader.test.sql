-- Disposable local Supabase only. Every change, including simulated hardening, rolls back.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '2s';
-- Simulate a reporting instance without PUBLIC access. Do not change the source DB.
revoke usage on schema public from public;
\ir usage-reader.sql
grant neo_usage_reader to postgres;
set local role neo_usage_reader;
do $check$
declare
  cmd text;
  tested int := 0;
begin
  if (select array_agg(calls order by day desc) from neo_acceptance.jev_daily)
     is distinct from array[7,20]::bigint[] then
    raise exception 'missing fixture or wrong UTC boundary';
  end if;
  foreach cmd in array array[
    'select * from public.profiles',
    'select * from public.jev_judge_global_usage',
    'select * from public.jev_judge_user_usage',
    'select * from auth.users',
    'select public.admin_list_users()',
    'select public.admin_create_invite_code(''DENIED'')',
    'select public.is_code_agent_admin()',
    'update public.profiles set is_admin=true where false',
    'delete from neo_acceptance.jev_daily where false',
    'insert into neo_acceptance.jev_daily(day,calls,est_cost_usd) values (current_date,1,0)',
    'update neo_acceptance.jev_daily set calls=0 where false',
    'create table neo_acceptance.forbidden(x int)'
  ] loop
    begin
      execute cmd;
      raise exception 'unexpectedly permitted: %', cmd;
    exception when insufficient_privilege then
      tested := tested + 1;
    end;
  end loop;
  raise notice 'PASS daily totals (UTC) and % server-side permission denials', tested;
end
$check$;
reset role;
rollback;
