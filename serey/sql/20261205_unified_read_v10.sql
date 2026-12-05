alter table public.bb_serey_users add column read_function_keys text[] not null default '{}'::text[];
create table public.bb_serey_data_readers(module_key text primary key references public.app_module_catalog(module_key), enabled boolean not null default false, description text not null);
alter table public.bb_serey_data_readers enable row level security;
revoke all on public.bb_serey_data_readers from public,anon,authenticated;
grant select on public.bb_serey_data_readers to service_role;
insert into public.bb_serey_data_readers(module_key,enabled,description) values('route.physical-stock-control',true,'Physical tracking ledger: remaining quantities and Stock Out invoice checks; not warehouse or batch accounting stock');
update public.bb_serey_users u set read_function_keys=array['route.physical-stock-control'],context='[]',knowledge_context_hash=null,function_revision=function_revision+1 where u.psc_live_enabled and 'route.physical-stock-control'=any(u.function_keys) and public.bb_serey_psc_scope(u.telegram_user_id)->>'ok'='true';

create function public.bb_serey_data_scope(p_telegram text,p_key text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare u public.bb_serey_users%rowtype; a public.app_users%rowtype; g public.app_user_module_access%rowtype; locs jsonb; admin boolean;
begin
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram and status='active';
 if not found or u.user_id is null or not exists(select 1 from public.bb_serey_settings where id=1 and enabled) then return jsonb_build_object('ok',false); end if;
 select * into a from public.app_users where user_id=u.user_id and active;
 if not found or (u.owner and (a.role<>'admin' or not exists(select 1 from public.bb_telegram_assistant_admins where telegram_user_id=p_telegram))) or (not u.owner and (a.role='admin' or not exists(select 1 from public.staff where staff_id=a.staff_id and lower(status)='active'))) then return jsonb_build_object('ok',false); end if;
 if p_key is null or not (p_key=any(u.function_keys)) or not exists(select 1 from public.app_module_catalog where module_key=p_key and active and manager_visible and (not coalesce(admin_only,false) or a.role='admin')) then return jsonb_build_object('ok',false); end if;
 admin:=lower(a.role)='admin';
 select * into g from public.app_user_module_access where user_id=a.user_id and lower(module_key)=lower(p_key) order by module_key limit 1;
 if not (admin or coalesce(g.can_view,false)) then return jsonb_build_object('ok',false); end if;
 select coalesce(jsonb_agg(jsonb_build_object('code',l.location_code,'name',l.location_name) order by l.location_code),'[]'::jsonb) into locs from public.locations l where l.active and (admin or exists(select 1 from public.app_user_location_access x where x.user_id=a.user_id and lower(x.location_code)=lower(l.location_code)));
 return jsonb_build_object('ok',true,'live',p_key=any(u.read_function_keys) and exists(select 1 from public.bb_serey_data_readers where module_key=p_key and enabled),'locations',locs,'create',admin or coalesce(g.can_create,false),'edit',admin or coalesce(g.can_edit,false),'approve',admin or coalesce(g.can_approve,false),'revision',u.function_revision);
end $$;
create or replace function public.bb_serey_psc_scope(p_telegram text)
returns jsonb language sql stable security invoker set search_path='' as $$
 select public.bb_serey_data_scope(p_telegram,'route.physical-stock-control')
$$;

create function public.bb_serey_permissions_v10(p_actor uuid,p_telegram text,p_keys text[] default null,p_read_keys text[] default null,p_revision integer default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r jsonb; u public.bb_serey_users%rowtype; f jsonb; rows jsonb:='[]'; allowed text[]:='{}'; reads text[]; ready boolean; permitted boolean; description text; k text;
begin
 r:=public.bb_serey_function_permissions(p_actor,p_telegram,null,null);
 if r->>'ok' is distinct from 'true' then return r; end if;
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram for update;
 for f in select value from jsonb_array_elements(r->'functions') loop
  k:=f->>'key'; description:=null;
  select d.description into description from public.bb_serey_data_readers d where d.module_key=k and d.enabled;
  ready:=found;
  permitted:=ready and f->>'eligible'='true' and (r->>'role'='admin' or exists(select 1 from public.app_user_module_access m where m.user_id=u.user_id and lower(m.module_key)=lower(k) and m.can_view));
  if permitted then allowed:=array_append(allowed,k); end if;
  rows:=rows||jsonb_build_array(f||jsonb_build_object('reader_ready',ready,'read_eligible',permitted,'reader_description',description));
 end loop;
 if p_keys is not null then
  if p_revision is distinct from u.function_revision then return jsonb_build_object('error','Permissions changed; reload before saving'); end if;
  if cardinality(p_keys)>250 or array_position(p_keys,null) is not null then return jsonb_build_object('error','Invalid function selection'); end if;
  if p_read_keys is null then
   select coalesce(array_agg(distinct x order by x),'{}') into reads from unnest(u.read_function_keys) x where x=any(p_keys) and x=any(allowed);
  else
   if cardinality(p_read_keys)>250 or array_position(p_read_keys,null) is not null or not (p_read_keys <@ p_keys) or not (p_read_keys <@ allowed) then return jsonb_build_object('error','Read access requires a connected reader, selected function and inherited View permission'); end if;
   select coalesce(array_agg(distinct x order by x),'{}') into reads from unnest(p_read_keys) x;
  end if;
  r:=public.bb_serey_function_permissions(p_actor,p_telegram,p_keys,p_revision);
  if r->>'ok' is distinct from 'true' then return r; end if;
  if reads is distinct from u.read_function_keys then
   update public.bb_serey_users set read_function_keys=reads,psc_live_enabled='route.physical-stock-control'=any(reads),function_revision=function_revision+1,context='[]',knowledge_context_hash=null,updated_at=now() where telegram_user_id=p_telegram returning function_revision into u.function_revision;
   insert into public.bb_serey_audit(actor,telegram_user_id,action) values(p_actor,p_telegram,'function_read_permissions');
   r:=r||jsonb_build_object('revision',u.function_revision);
  end if;
 else reads:=u.read_function_keys;
 end if;
 return r||jsonb_build_object('functions',rows,'read_selected',reads,'data_connected',true);
end $$;
-- Legacy endpoint cannot grant access outside the unified permission editor.
create or replace function public.bb_serey_psc_config(p_actor uuid,p_telegram text,p_enabled boolean)
returns jsonb language sql security invoker set search_path='' as $$
 select jsonb_build_object('error','Manage live read access in BIG BROTHER Permission. Reload Serey Management.')
$$;
revoke all on function public.bb_serey_data_scope(text,text),public.bb_serey_permissions_v10(uuid,text,text[],text[],integer) from public,anon,authenticated;
grant execute on function public.bb_serey_data_scope(text,text),public.bb_serey_permissions_v10(uuid,text,text[],text[],integer) to service_role;
