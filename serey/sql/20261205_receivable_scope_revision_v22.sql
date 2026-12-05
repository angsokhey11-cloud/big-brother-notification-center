create or replace function public.bb_serey_ar_scope(p_telegram text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare u public.bb_serey_users%rowtype; a public.app_users%rowtype; k text; s jsonb; v jsonb; result jsonb:='{}'; locs jsonb; allowed boolean; admin boolean;
begin
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram and status='active';
 if not found or u.user_id is null or not exists(select 1 from public.bb_serey_settings where id=1 and enabled) then return jsonb_build_object('ok',false);end if;
 select * into a from public.app_users where user_id=u.user_id and active;
 if not found or not exists(select 1 from public.app_user_module_access m where m.user_id=a.user_id and lower(m.module_key)='accounts_receivable' and m.can_view) then return jsonb_build_object('ok',false);end if;
 admin:=a.role='admin';
 foreach k in array array['route.ar-all','route.ar-your','route.sales-support-your-receivable'] loop
  s:=public.bb_serey_data_scope(p_telegram,k);
  allowed:=s->>'ok'='true' and exists(select 1 from public.app_user_module_access m where m.user_id=a.user_id and lower(m.module_key)=k and m.can_view);
  if allowed then
   select coalesce(jsonb_agg(jsonb_build_object('code',l.location_code,'name',coalesce(l.location_name,l.location_code)) order by l.location_code),'[]') into locs
   from public.locations l where coalesce(l.active,true) and
    (case when k='route.ar-all' then exists(select 1 from public.app_user_location_access m where m.user_id=a.user_id and lower(m.location_code)=lower(l.location_code))
          else admin or (nullif(btrim(a.staff_id),'') is not null and lower(btrim(coalesce(l.salesperson_staff_id,'')))=lower(btrim(a.staff_id))) end);
   v:=jsonb_build_object('ok',true,'live',s->>'live'='true','locations',locs,'revision',u.function_revision);
  else v:=jsonb_build_object('ok',false,'live',false,'locations','[]'::jsonb);end if;
  result:=result||jsonb_build_object(k,v);
 end loop;
 return jsonb_build_object('ok',true,'approval',exists(select 1 from public.app_user_module_access m where m.user_id=a.user_id and lower(m.module_key)='accounts_receivable' and m.can_approve),'all',result->'route.ar-all','your',result->'route.ar-your','support',result->'route.sales-support-your-receivable');
end $$;

