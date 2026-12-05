alter table public.bb_serey_users add column psc_live_enabled boolean not null default false;
create function public.bb_serey_psc_scope(p_telegram text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare u public.bb_serey_users%rowtype; a public.app_users%rowtype; g public.app_user_module_access%rowtype; locs jsonb; admin boolean; canview boolean;
begin
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram and status='active';
 if not found or u.user_id is null or not exists(select 1 from public.bb_serey_settings where id=1 and enabled) then return jsonb_build_object('ok',false); end if;
 select * into a from public.app_users where user_id=u.user_id and active;
 if not found or (u.owner and (a.role<>'admin' or not exists(select 1 from public.bb_telegram_assistant_admins where telegram_user_id=p_telegram))) or (not u.owner and (a.role='admin' or not exists(select 1 from public.staff where staff_id=a.staff_id and lower(status)='active'))) then return jsonb_build_object('ok',false); end if;
 if not ('route.physical-stock-control'=any(u.function_keys)) or not exists(select 1 from public.app_module_catalog where module_key='route.physical-stock-control' and active and manager_visible and (not admin_only or a.role='admin')) then return jsonb_build_object('ok',false); end if;
 admin:=lower(a.role)='admin';
 select * into g from public.app_user_module_access where user_id=a.user_id and lower(module_key)='route.physical-stock-control' order by module_key limit 1;
 canview:=admin or coalesce(g.can_view,false);
 if not canview then return jsonb_build_object('ok',false); end if;
 select coalesce(jsonb_agg(jsonb_build_object('code',l.location_code,'name',l.location_name) order by l.location_code),'[]'::jsonb) into locs from public.locations l where l.active and (admin or exists(select 1 from public.app_user_location_access x where x.user_id=a.user_id and lower(x.location_code)=lower(l.location_code)));
 return jsonb_build_object('ok',true,'live',u.psc_live_enabled,'locations',locs,'create',admin or coalesce(g.can_create,false),'edit',admin or coalesce(g.can_edit,false),'approve',admin or coalesce(g.can_approve,false),'revision',u.function_revision);
end $$;
create function public.bb_serey_psc_config(p_actor uuid,p_telegram text,p_enabled boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare u public.bb_serey_users%rowtype; s jsonb;
begin
 if not exists(select 1 from public.app_users where user_id=p_actor and active and role='admin') then raise exception 'Admin required'; end if;
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram for update;
 if not found or u.user_id is null then return jsonb_build_object('error','Verified account required'); end if;
 if p_enabled is null then return jsonb_build_object('error','Invalid setting'); end if;
 if p_enabled then
  s:=public.bb_serey_psc_scope(p_telegram);
  if s->>'ok' is distinct from 'true' or jsonb_array_length(s->'locations')=0 then return jsonb_build_object('error','Activate user and save Physical Stock Control permission with warehouse access first'); end if;
 end if;
 if u.psc_live_enabled is distinct from p_enabled then
  update public.bb_serey_users set psc_live_enabled=p_enabled,function_revision=function_revision+1,context='[]',knowledge_context_hash=null,updated_at=now() where telegram_user_id=p_telegram;
  insert into public.bb_serey_audit(actor,telegram_user_id,action) values(p_actor,p_telegram,case when p_enabled then 'psc_live_enabled' else 'psc_live_disabled' end);
 end if;
 return jsonb_build_object('ok',true,'enabled',p_enabled);
end $$;
create function public.bb_serey_psc_read(p_telegram text,p_operation text,p_location text,p_query text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare s jsonb; loc jsonb; lcode text; lname text; matches int; d date:=(now() at time zone 'Asia/Phnom_Penh')::date; r public.physical_stock_reports_v2%rowtype; items jsonb; n int; q text:=btrim(coalesce(p_query,'')); ik text; active_match boolean;
begin
 s:=public.bb_serey_psc_scope(p_telegram);
 if s->>'ok' is distinct from 'true' or s->>'live' is distinct from 'true' then return jsonb_build_object('status','denied'); end if;
 if p_operation is null or p_operation not in ('remaining','invoice') or char_length(q)>100 or char_length(coalesce(p_location,''))>150 then return jsonb_build_object('status','invalid'); end if;
 select count(*), (jsonb_agg(x)->0) into matches,loc from jsonb_array_elements(s->'locations') x where (btrim(coalesce(p_location,''))='' or lower(x->>'code')=lower(btrim(p_location)) or lower(x->>'name')=lower(btrim(p_location)));
 if matches<>1 then return jsonb_build_object('status',case when matches=0 then 'location_denied' else 'choose_location' end); end if;
 lcode:=loc->>'code'; lname:=loc->>'name';
 if p_operation='remaining' then
  select * into r from public.physical_stock_reports_v2 where location_code=lcode and closed_at is null and deleted_at is null order by report_no desc limit 1;
  if not found then return jsonb_build_object('status','no_active_report','location',lname,'date',d); end if;
  with rows as (select s.product_code,coalesce(p.product_name,s.product_code) name,coalesce(p.unit,'') unit,s.opening,s.stock_in,s.stock_out,s.additional,s.closing from public.bb_psc_summary_v2(r.id,d) s left join public.products p on p.product_code=s.product_code where (q='' or lower(s.product_code)=lower(q) or strpos(lower(coalesce(p.product_name,'')),lower(q))>0) and (q<>'' or s.closing<>0)), ranked as (select *,row_number() over(order by name,product_code) rn from rows)
  select coalesce(jsonb_agg(to_jsonb(ranked)-'rn' order by rn) filter(where rn<=8),'[]'::jsonb),count(*) into items,n from ranked;
  return jsonb_build_object('status','ok','operation','remaining','location',lname,'date',d,'report',r.report_no,'items',items,'total',n);
 end if;
 ik:=public.bb_psc_invoice_key_v2('INV:'||regexp_replace(q,'^INV[[:space:]]*[:-][[:space:]]*','','i'));
 if ik is null or q!~*'^(INV[[:space:]]*[:-][[:space:]]*)?[0-9]{1,40}$' then return jsonb_build_object('status','invalid_invoice'); end if;
 with rows as (select m.working_date,m.created_at,r.report_no,r.closed_at is null as active_report,substring(m.reference from '(?i)^INV[[:space:]]*[:-][[:space:]]*([0-9]{1,40})') invoice from public.physical_stock_movements_v1 m join public.physical_stock_reports_v2 r on r.id=m.report_id and r.location_code=lcode where m.location_code=lcode and m.movement_type='out' and m.voided_at is null and r.deleted_at is null and public.bb_psc_invoice_key_v2(m.reference)=ik), ranked as (select *,row_number() over(order by active_report desc,working_date desc,report_no desc,created_at desc) rn from rows)
 select coalesce(jsonb_agg(to_jsonb(ranked)-'rn'-'created_at' order by rn) filter(where rn<=8),'[]'::jsonb),count(*),coalesce(bool_or(active_report),false) into items,n,active_match from ranked;
 return jsonb_build_object('status','ok','operation','invoice','location',lname,'date',d,'invoice',ik,'items',items,'total',n,'active_match',active_match);
end $$;
revoke all on function public.bb_serey_psc_scope(text),public.bb_serey_psc_config(uuid,text,boolean),public.bb_serey_psc_read(text,text,text,text) from public,anon,authenticated;
grant execute on function public.bb_serey_psc_scope(text),public.bb_serey_psc_config(uuid,text,boolean),public.bb_serey_psc_read(text,text,text,text) to service_role;
