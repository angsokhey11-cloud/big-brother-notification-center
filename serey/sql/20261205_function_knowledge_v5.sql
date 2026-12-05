create table public.bb_serey_function_knowledge(
 module_key text primary key references public.app_module_catalog(module_key),
 title text not null check(char_length(title) between 1 and 180),
 body text not null check(char_length(body) between 1 and 6000),
 source_reference text not null check(char_length(source_reference) between 1 and 1500),
 required_action text not null check(required_action in ('view','create','edit','approve')),
 status text not null default 'draft' check(status in ('draft','approved','update_required','suspended')),
 revision integer not null default 1,
 updated_by uuid references auth.users(id) on delete set null,
 approved_by uuid references auth.users(id) on delete set null,
 approved_at timestamptz,
 updated_at timestamptz not null default now()
);
alter table public.bb_serey_function_knowledge enable row level security;
revoke all on public.bb_serey_function_knowledge from public,anon,authenticated;
grant select,insert,update on public.bb_serey_function_knowledge to service_role;
alter table public.bb_serey_users add column knowledge_context_hash text;
create function public.bb_serey_knowledge_admin(p_actor uuid,p_action text,p_key text default null,p_revision integer default null,p_title text default null,p_body text default null,p_source text default null,p_required text default null,p_status text default null)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare k public.bb_serey_function_knowledge%rowtype; found_row boolean;
begin
 if not exists(select 1 from public.app_users where user_id=p_actor and active and role='admin') then raise exception 'Admin required'; end if;
 if p_action='list' then
  return jsonb_build_object('ok',true,'functions',(select coalesce(jsonb_agg(jsonb_build_object('key',c.module_key,'name',c.module_name,'group',c.module_group,'path',c.menu_path,'action',c.route_action,'guide',case when g.module_key is not null then to_jsonb(g)-'updated_by'-'approved_by' else null end) order by c.sort_order,c.module_key),'[]'::jsonb) from public.app_module_catalog c left join public.bb_serey_function_knowledge g on g.module_key=c.module_key where c.active and c.manager_visible and c.module_key like 'route.%' and c.permission_level in ('ROUTE','SUBMENU')));
 end if;
 if not exists(select 1 from public.app_module_catalog where module_key=p_key and active and manager_visible and module_key like 'route.%' and permission_level in ('ROUTE','SUBMENU')) then return jsonb_build_object('error','Unknown or inactive function'); end if;
 perform pg_advisory_xact_lock(hashtextextended('serey-guide:'||p_key,0));
 select * into k from public.bb_serey_function_knowledge where module_key=p_key for update;
 found_row:=found;
 if p_revision is distinct from coalesce(k.revision,0) then return jsonb_build_object('error','Guide changed; reload before saving'); end if;
 if p_action='save' then
  if coalesce(char_length(trim(p_title)),0) not between 1 and 180 or coalesce(char_length(trim(p_body)),0) not between 1 and 6000 or coalesce(char_length(trim(p_source)),0) not between 1 and 1500 or coalesce(p_required,'') not in ('view','create','edit','approve') then return jsonb_build_object('error','Title, guide, source and required action are required'); end if;
  insert into public.bb_serey_function_knowledge(module_key,title,body,source_reference,required_action,updated_by) values(p_key,trim(p_title),trim(p_body),trim(p_source),p_required,p_actor)
  on conflict(module_key) do update set title=excluded.title,body=excluded.body,source_reference=excluded.source_reference,required_action=excluded.required_action,status='draft',revision=bb_serey_function_knowledge.revision+1,updated_at=now(),updated_by=p_actor,approved_by=null,approved_at=null;
 elsif p_action='state' then
  if not found_row or coalesce(p_status,'') not in ('approved','draft','update_required','suspended') or (p_status='approved' and k.status<>'draft') then return jsonb_build_object('error','Save a reviewed draft before approval'); end if;
  update public.bb_serey_function_knowledge set status=p_status,revision=revision+1,updated_at=now(),updated_by=p_actor,approved_by=case when p_status='approved' then p_actor else null end,approved_at=case when p_status='approved' then now() else null end where module_key=p_key;
 else return jsonb_build_object('error','Unknown knowledge action'); end if;
 insert into public.bb_serey_audit(actor,action) values(p_actor,'knowledge:'||p_action||':'||p_key||coalesce(':'||p_status,''));
 return jsonb_build_object('ok',true);
end; $$;
revoke all on function public.bb_serey_knowledge_admin(uuid,text,text,integer,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.bb_serey_knowledge_admin(uuid,text,text,integer,text,text,text,text,text) to service_role;
create function public.bb_serey_knowledge_bundle(p_telegram text)
returns jsonb language plpgsql stable security invoker set search_path=public as $$
declare u public.bb_serey_users%rowtype; a public.app_users%rowtype; docs jsonb; locs jsonb; total int;
begin
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram and status='active';
 if not found or u.user_id is null then return jsonb_build_object('ok',false); end if;
 select * into a from public.app_users where user_id=u.user_id and active;
 if not found or (u.owner and (a.role<>'admin' or not exists(select 1 from public.bb_telegram_assistant_admins where telegram_user_id=p_telegram))) or (not u.owner and (a.role='admin' or not exists(select 1 from public.staff where staff_id=a.staff_id and lower(status)='active'))) then return jsonb_build_object('ok',false); end if;
 with eligible as (
 select c.module_key,c.module_name,c.menu_path,k.title,k.body,k.revision,k.required_action,c.sort_order
 from public.bb_serey_function_knowledge k join public.app_module_catalog c on c.module_key=k.module_key
 left join lateral (select ma.* from public.app_user_module_access ma where ma.user_id=a.user_id and (lower(trim(ma.module_key))='*' or lower(trim(ma.module_key))=lower(c.module_key)) order by (ma.module_key='*') desc,ma.module_key limit 1) g on true
 where k.status='approved' and c.active and c.manager_visible and c.permission_level in ('ROUTE','SUBMENU') and c.module_key=any(u.function_keys)
 and (a.role='admin' or (not coalesce(c.admin_only,false) and coalesce(case coalesce(c.route_action,'view') when 'view' then g.can_view when 'create' then g.can_create when 'edit' then g.can_edit when 'approve' then g.can_approve else false end,false) and coalesce(case k.required_action when 'view' then g.can_view when 'create' then g.can_create when 'edit' then g.can_edit when 'approve' then g.can_approve else false end,false)))
 ), ranked as (select *,sum(char_length(body)+char_length(title)+300) over(order by sort_order,module_key) running from eligible)
 select coalesce(jsonb_agg(jsonb_build_object('key',module_key,'name',module_name,'path',menu_path,'title',title,'body',body,'revision',revision,'action',required_action) order by sort_order,module_key) filter(where running<=18000),'[]'::jsonb),count(*) into docs,total from ranked;
 select coalesce(jsonb_agg(l.location_name order by l.location_code),'[]'::jsonb) into locs from public.locations l where coalesce(l.active,true) and (a.role='admin' or exists(select 1 from public.app_user_location_access la where la.user_id=a.user_id and la.location_code=l.location_code));
 return jsonb_build_object('ok',true,'docs',docs,'locations',locs,'role',a.role,'revision',u.function_revision,'limited',total>jsonb_array_length(docs));
end; $$;
revoke all on function public.bb_serey_knowledge_bundle(text) from public,anon,authenticated;
grant execute on function public.bb_serey_knowledge_bundle(text) to service_role;
insert into public.bb_serey_function_knowledge(module_key,title,body,source_reference,required_action) values
('route.physical-stock-control','Record an issued sales invoice — Stock Out',$guide$Purpose: Physical Stock Control records warehouse physical movements. These steps record stock leaving the warehouse for an already issued sales invoice, not the creation of a new accounting sales invoice.
1. Open Stock Control > Physical Stock Control. Choose the correct authorized Warehouse (e.g. Siem Reap only if assigned). Check the transaction Date. Confirm there is an active stock report.
2. On Overview select Stock Out (ស្តុកចេញ). If Stock Out is unavailable, the app requires create access and an active report. Do not create or close a report merely to bypass this; ask the authorized supervisor.
3. Enter the invoice digits in Invoice Number / លេខវិក្កយបត្រ. The screen already displays INV:. The input strips an INV: or INV- prefix and requires 1–40 digits.
4. Enter the required Reference / បរិយាយ (customer or reference with note). Add Product / បន្ថែមផលិតផល opens Select Product. Search by product name or code, choose the product, enter Qty in its displayed unit. Repeat for each product on the invoice. Only products with remaining available stock appear for Stock Out. Quantities must be positive; do not invent a quantity or substitute a product.
5. Compare the date, invoice number, reference, product lines and quantities with the original invoice. Press Confirm Stock Out. A successful save opens Stock Preview. Review Recorded Transactions and the remaining stock; use Search invoice or reference and the Stock Date if necessary.
6. If the app warns the invoice already exists, search Stock Preview and verify the prior entry; do not save a second movement. If a product is not available or stock is insufficient, stop and ask the authorized supervisor to investigate. Do not use Additional Stock as a workaround.
Boundary: The guide does not authorize sales creation, correcting/deleting movements, opening/closing reports, or inventory adjustments. This is a source-derived draft; company-specific approval procedures must be reviewed by Admin. Serey cannot see live balances or submit entries.$guide$,'big-brother-dashboard@526fc1f610a1ccfbc091d8598f80b94f0cd7866b: physical-stock-control.html; physical-stock-control-v2.js (labels, movement, movementReference, saveMovement, preview, productChoices). Cloud UI v2.13.','create'),
('route.sales-support-your-receivable','Find an authorized outstanding invoice',$guide$Purpose: Sales Support > Your Receivable opens the Your Receivable view, not All Receivables. Its access profile is scoped to assigned locations.
1. Open Sales Support > Your Receivable.
2. Type or choose invoice no. to search by invoice number, or Type or choose customer name to filter by customer. Use the location dropdown (All permitted locations or an assigned location), currency dropdown (USD or KHR), and status dropdown (Outstanding, Overdue, Processing).
3. For a date range, select Filter Date By (Invoice Date or Due Date), then From Date and To Date. Minimum Outstanding and Maximum Outstanding filter the amount. Clear Date / Amount resets those range filters. Refresh reloads the view.
4. Check the Invoice No, Date, Due Date, Customer, Location and outstanding amount shown in the authorized view. Do not treat an assigned-location result as a company-wide total. Keep USD and KHR separate.
Boundary: This lesson covers viewing and filtering only. It does not teach receiving, clearing or approving payments. Serey cannot retrieve live invoices or balances; the staff member must open the app and check. No instruction to access All Receivables or bypass location restrictions.$guide$,'big-brother-dashboard@526fc1f610a1ccfbc091d8598f80b94f0cd7866b: supabase-sales-support-your-receivable.js; big-brother-ar@24aa24915d0c3e081ebfac72da5244d6f0e4f37b: your-receivable.html, legacy-google-v3.html, supabase-ar-adapter.js.','view');
