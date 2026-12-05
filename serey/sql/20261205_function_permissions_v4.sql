alter table public.bb_serey_users add column function_keys text[] not null default '{}', add column function_revision integer not null default 0;
create or replace function public.bb_serey_function_permissions(p_actor uuid,p_telegram text,p_keys text[] default null,p_revision integer default null)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare u public.bb_serey_users%rowtype; a public.app_users%rowtype; rows jsonb; locs jsonb; allowed text[]; previous text[];
begin
 if not exists(select 1 from public.app_users where user_id=p_actor and active and role='admin') then raise exception 'Admin required'; end if;
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram for update;
 if not found or u.user_id is null or u.status not in ('verified','active','suspended') then return jsonb_build_object('error','Verify staff identity first'); end if;
 select * into a from public.app_users where user_id=u.user_id;
 if not found or not coalesce(a.active,false) or (u.owner and (a.role<>'admin' or not exists(select 1 from public.bb_telegram_assistant_admins where telegram_user_id=p_telegram))) or (not u.owner and (a.role='admin' or not exists(select 1 from public.staff where staff_id=a.staff_id and lower(status)='active'))) then return jsonb_build_object('error','Linked account is inactive or no longer eligible'); end if;
 select coalesce(jsonb_agg(jsonb_build_object('key',c.module_key,'name',c.module_name,'group',c.module_group,'path',c.menu_path,'action',coalesce(c.route_action,'view'),'can_view',a.role='admin' or coalesce(g.can_view,false),'can_create',a.role='admin' or coalesce(g.can_create,false),'can_edit',a.role='admin' or coalesce(g.can_edit,false),'can_approve',a.role='admin' or coalesce(g.can_approve,false),'eligible',e.ok) order by c.sort_order,c.module_key),'[]'::jsonb),coalesce(array_agg(c.module_key) filter(where e.ok),'{}'::text[])
 into rows,allowed
 from public.app_module_catalog c
 left join lateral (select ma.* from public.app_user_module_access ma where ma.user_id=a.user_id and (lower(trim(ma.module_key))='*' or lower(trim(ma.module_key))=lower(c.module_key)) order by (ma.module_key='*') desc,ma.module_key limit 1) g on true
 cross join lateral (select (a.role='admin' or (not coalesce(c.admin_only,false) and coalesce(case coalesce(c.route_action,'view') when 'view' then g.can_view when 'create' then g.can_create when 'edit' then g.can_edit when 'approve' then g.can_approve else false end,false))) as ok) e
 where c.active and c.manager_visible and c.permission_level in ('ROUTE','SUBMENU') and c.module_key like 'route.%';
 select coalesce(jsonb_agg(jsonb_build_object('code',l.location_code,'name',l.location_name) order by l.location_name),'[]'::jsonb) into locs
 from public.locations l where coalesce(l.active,true) and (a.role='admin' or exists(select 1 from public.app_user_location_access la where la.user_id=a.user_id and la.location_code=l.location_code));
 if p_keys is not null then
  if p_revision is distinct from u.function_revision then return jsonb_build_object('error','Permissions changed; reload before saving'); end if;
  if cardinality(p_keys)>250 or array_position(p_keys,null) is not null or not (p_keys <@ allowed) then return jsonb_build_object('error','One or more functions are not authorized in BIG BROTHER'); end if;
  previous:=u.function_keys;
  select coalesce(array_agg(distinct k order by k),'{}'::text[]) into u.function_keys from unnest(p_keys) k;
  if previous is distinct from u.function_keys then
   update public.bb_serey_users set function_keys=u.function_keys,function_revision=function_revision+1,context='[]'::jsonb,context_at=now(),updated_at=now() where telegram_user_id=p_telegram returning function_revision into u.function_revision;
   insert into public.bb_serey_audit(actor,telegram_user_id,action) values(p_actor,p_telegram,'function_permissions');
  end if;
 end if;
 return jsonb_build_object('ok',true,'functions',rows,'locations',locs,'selected',u.function_keys,'revision',u.function_revision,'status',u.status,'role',a.role,'training_connected',false,'data_connected',false);
end; $$;
revoke all on function public.bb_serey_function_permissions(uuid,text,text[],integer) from public,anon,authenticated;
grant execute on function public.bb_serey_function_permissions(uuid,text,text[],integer) to service_role;
