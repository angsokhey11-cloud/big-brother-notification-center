create function public.bb_serey_reserve_reasoning(p_update bigint,p_telegram text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare cfg public.bb_serey_settings%rowtype; u public.bb_serey_usage%rowtype; used numeric;
begin
 select * into cfg from public.bb_serey_settings where id=1 for update;
 if not found or not cfg.enabled then return false;end if;
 select * into u from public.bb_serey_usage where update_id=p_update and telegram_user_id=p_telegram and state='completed' for update;
 if not found or not exists(select 1 from public.bb_serey_users where telegram_user_id=p_telegram and status='active') then return false;end if;
 select coalesce(sum(cost_usd),0) into used from public.bb_serey_usage where created_at>=date_trunc('month',now() at time zone 'Asia/Phnom_Penh') at time zone 'Asia/Phnom_Penh';
 if used+0.02>cfg.monthly_budget then return false;end if;
 update public.bb_serey_usage set state='reserved',cost_usd=cost_usd+0.02 where update_id=p_update and telegram_user_id=p_telegram;
 return true;
end $$;
revoke all on function public.bb_serey_reserve_reasoning(bigint,text) from public,anon,authenticated;
grant execute on function public.bb_serey_reserve_reasoning(bigint,text) to service_role;