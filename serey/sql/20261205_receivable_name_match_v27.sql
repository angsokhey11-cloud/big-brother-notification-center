create or replace function public.bb_serey_ar_read(p_telegram text,p_operation text,p_scope text default 'auto',p_location text default '',p_query text default '',p_invoice text default '',p_currency text default '',p_status text default 'all',p_from text default '',p_to text default '',p_date_by text default 'invoice',p_page int default 1,p_min text default '',p_max text default '')
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare s jsonb; a jsonb; key text; op text:=p_operation; loc jsonb; lc text; n int; d1 date;d2 date; mn numeric;mx numeric; today date:=(now() at time zone 'Asia/Phnom_Penh')::date; q text:=btrim(coalesce(p_query,'')); inv text:=btrim(coalesce(p_invoice,'')); cur text:=upper(btrim(coalesce(p_currency,''))); rows jsonb:='[]'; totals jsonb:='[]'; total_count bigint:=0; size int:=8; offs int; iid text; match_count int; header jsonb; breakdown jsonb:='[]'::jsonb; 
begin
 s:=public.bb_serey_ar_scope(p_telegram);
 if p_scope is null or p_scope not in ('auto','all','your','support') or op is null or op not in ('summary','invoices','customers','locations','aging','invoice','payments','requests') or p_status is null or p_status not in ('all','outstanding','overdue','processing') or p_date_by is null or p_date_by not in ('invoice','due') or p_page is null or p_page not between 1 and 2000 or char_length(q)>120 or char_length(inv)>80 or char_length(coalesce(p_location,''))>150 or (cur<>'' and cur not in ('USD','KHR')) then return jsonb_build_object('status','invalid');end if;
 if p_scope='auto' then
  key:=case when s->'all'->>'live'='true' then 'all' when s->'your'->>'live'='true' then 'your' when s->'support'->>'live'='true' then 'support' end;
 elsif p_scope='your' then key:=case when s->'your'->>'live'='true' then 'your' when s->'support'->>'live'='true' then 'support' else 'your' end;
 else key:=p_scope;end if;
 if key is null or s->key->>'live' is distinct from 'true' then return jsonb_build_object('status','read_not_enabled');end if;
 a:=s->key;
 if coalesce(p_location,'')<>'' then
  select count(*),jsonb_agg(x)->0 into n,loc from jsonb_array_elements(a->'locations') x where lower(btrim(x->>'code'))=lower(btrim(p_location)) or lower(btrim(x->>'name'))=lower(btrim(p_location));
  if n<>1 then return jsonb_build_object('status','location_denied');end if;lc:=loc->>'code';
 end if;
 if coalesce(p_from,'')<>'' and p_from!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or coalesce(p_to,'')<>'' and p_to!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or coalesce(p_min,'')<>'' and p_min!~'^[0-9]{1,14}(\.[0-9]{1,4})?$' or coalesce(p_max,'')<>'' and p_max!~'^[0-9]{1,14}(\.[0-9]{1,4})?$' then return jsonb_build_object('status','invalid');end if;
 begin d1:=nullif(p_from,'')::date;d2:=nullif(p_to,'')::date;mn:=nullif(p_min,'')::numeric;mx:=nullif(p_max,'')::numeric;exception when others then return jsonb_build_object('status','invalid');end;
 if d1>d2 or mn>mx then return jsonb_build_object('status','invalid');end if;
 if op in ('invoice','payments','requests') and inv='' then return jsonb_build_object('status','invoice_required');end if;
 -- Targeted invoice lists can fit a whole customer's statement in one bounded result.
 if op='invoices' and (q<>'' or inv<>'') then size:=50;end if;
 offs:=(p_page-1)*size;
 -- Scope ALL rows by CURRENT customer location, never by sale warehouse.
 -- Restrict to the same open A/R population as bb_ar_list(_all).
 with base as materialized (
  select i.invoice_id,i.invoice_no,i.invoice_date,i.due_date,i.customer_id,coalesce(i.customer_name_snapshot,'') customer,coalesce(c.location_code,'') location_code,coalesce(l.location_name,c.location_code,'') location_name,
   coalesce(i.currency,'USD') currency,coalesce(i.exchange_rate,1) exchange_rate,coalesce(i.grand_total,0) grand_total,coalesce(i.amount_paid,0) amount_paid,coalesce(i.outstanding,0) outstanding,i.payment_method,
   coalesce(i.salesperson_name_snapshot,'') salesperson,coalesce(l.salesperson_name,'') receivable_owner,
   case when pr.request_id is not null then 'Processing' when i.due_date<today then 'Overdue' else 'Outstanding' end ar_status,
   pr.request_id,pr.requested_by_name_snapshot requested_by,
   case when i.due_date is null then 'No due date' when i.due_date>=today then 'Not due' when today-i.due_date<=30 then '1–30' when today-i.due_date<=60 then '31–60' when today-i.due_date<=90 then '61–90' else '91+' end aging,
   coalesce(i.location_code,'') sale_location_code
  from public.invoices i left join public.customers c on c.customer_id=i.customer_id left join public.locations l on l.location_code=c.location_code
  left join lateral(select r.request_id,r.requested_by_name_snapshot from public.ar_request_allocations x join public.ar_payment_requests r on r.request_id=x.request_id where x.invoice_id=i.invoice_id and lower(coalesce(r.status,''))='processing' order by r.created_at desc limit 1) pr on true
  where coalesce(i.outstanding,0)>0 and lower(btrim(coalesce(i.payment_method,''))) in ('credit','partially paid in cash','partially paid in bank')
    and exists(select 1 from jsonb_array_elements(a->'locations') z where lower(z->>'code')=lower(c.location_code))
    and (lc is null or lower(c.location_code)=lower(lc))
    and (cur='' or upper(coalesce(i.currency,'USD'))=cur)
    and (q='' or (case when lower(q)~'^cus-[0-9]+
    and (inv='' or lower(btrim(i.invoice_no))=lower(inv))
    and (d1 is null or (case when p_date_by='due' then i.due_date else i.invoice_date end)>=d1)
    and (d2 is null or (case when p_date_by='due' then i.due_date else i.invoice_date end)<=d2)
    and (mn is null or i.outstanding>=mn) and (mx is null or i.outstanding<=mx)
 ), filtered as materialized (select * from base where p_status='all' or lower(ar_status)=p_status),
 sums as (select currency,count(*) invoice_count,count(distinct customer_id) customer_count,sum(outstanding) outstanding,sum(grand_total) grand_total,sum(amount_paid) amount_paid,count(*) filter(where ar_status='Overdue') overdue_count,coalesce(sum(outstanding) filter(where ar_status='Overdue'),0) overdue,coalesce(sum(outstanding) filter(where ar_status='Processing'),0) processing from filtered group by currency),
 location_sums as (select location_code, max(location_name) location_name,currency,count(*) invoice_count,count(distinct customer_id) customer_count,sum(outstanding) outstanding,sum(grand_total) grand_total,sum(amount_paid) amount_paid,coalesce(sum(outstanding) filter(where ar_status='Overdue'),0) overdue,coalesce(sum(outstanding) filter(where ar_status='Processing'),0) processing,count(*) filter(where ar_status='Overdue') overdue_count from filtered where op='summary' group by location_code,currency),
 grouped as (
 select currency,case op when 'customers' then coalesce(customer_id,'') when 'locations' then location_code else aging end group_key,
 case op when 'customers' then max(customer) when 'locations' then max(location_name) else max(aging) end name,
 count(*) invoice_count,sum(outstanding) outstanding,min(invoice_date) first_invoice_date,max(invoice_date) last_invoice_date
 from filtered where op in ('customers','locations','aging')
 group by currency,case op when 'customers' then coalesce(customer_id,'') when 'locations' then location_code else aging end 
 ), gp as(select * from grouped order by currency,outstanding desc,group_key limit size offset offs),
 ip as(select filtered.*,sum(outstanding) over(partition by customer_id,currency) customer_outstanding,count(*) over(partition by customer_id,currency) customer_invoice_count from filtered order by customer_id,invoice_date,invoice_no,invoice_id limit size offset offs)
 select (select count(*) from filtered),coalesce((select jsonb_agg(to_jsonb(sums) order by currency) from sums),'[]'),
 case when op in ('customers','locations','aging') then coalesce((select jsonb_agg(to_jsonb(gp) order by currency,outstanding desc,group_key) from gp),'[]') when op in ('invoices','invoice') then coalesce((select jsonb_agg(to_jsonb(ip)-'invoice_id'-'request_id' order by invoice_date,invoice_no,invoice_id) from ip),'[]') else '[]'::jsonb end,
 case when op in ('customers','locations','aging') then (select count(*) from grouped) else (select count(*) from filtered) end,
 (select min(invoice_id) from filtered),
 coalesce((select jsonb_agg(to_jsonb(location_sums) order by location_code,currency) from location_sums),'[]'::jsonb)
 into match_count,totals,rows,total_count,iid,breakdown;
 if op in ('invoice','payments','requests') and match_count>1 then return jsonb_build_object('status','ambiguous_invoice','matches',match_count);end if;
 if op in ('invoice','payments','requests') and match_count=0 then return jsonb_build_object('status','no_open_invoice','scope',key);end if;
 if op='requests' and not exists(select 1 from public.bb_serey_users u join public.app_user_module_access m on m.user_id=u.user_id where u.telegram_user_id=p_telegram and lower(m.module_key)='accounts_receivable' and m.can_approve) then return jsonb_build_object('status','approval_required');end if;
 if op='payments' then
  -- Report invoice allocation, never the full value of a shared payment.
  with v as(
   select p.payment_date,p.payment_method,p.bank_payment,p.currency payment_currency,x.currency,sum(x.applied_amount) applied_amount,p.payment_id,coalesce(p.approved_by_name_snapshot,p.entered_by_name_snapshot,'') approved_by
   from public.payments p join public.payment_allocations x on x.payment_id=p.payment_id where x.invoice_id=iid
   group by p.payment_date,p.payment_method,p.bank_payment,p.currency,x.currency,p.payment_id,p.approved_by_name_snapshot,p.entered_by_name_snapshot
   union all
   select p.payment_date,p.payment_method,p.bank_payment,p.currency,p.currency,p.amount,p.payment_id,coalesce(p.approved_by_name_snapshot,p.entered_by_name_snapshot,'')
   from public.payments p where p.invoice_id=iid and not exists(select 1 from public.payment_allocations x where x.payment_id=p.payment_id)
   ),pg as(select * from v order by payment_date desc,payment_id desc,currency limit size offset offs)
   select (select count(*) from v),coalesce(jsonb_agg(to_jsonb(pg)-'payment_id' order by payment_date desc,payment_id desc,currency),'[]') into total_count,rows from pg;
 elsif op='requests' then
  with v as(select r.request_id,r.request_date,r.status,r.payment_method,r.request_type,r.requested_by_name_snapshot requested_by,r.reviewed_by_name_snapshot reviewed_by,r.reviewed_at,x.currency,sum(x.requested_amount) requested_amount
   from public.ar_request_allocations x join public.ar_payment_requests r on r.request_id=x.request_id where x.invoice_id=iid group by r.request_id,r.request_date,r.status,r.payment_method,r.request_type,r.requested_by_name_snapshot,r.reviewed_by_name_snapshot,r.reviewed_at,x.currency),
   pg as(select * from v order by request_date desc,request_id desc limit size offset offs)
   select (select count(*) from v),coalesce(jsonb_agg(to_jsonb(pg)-'request_id' order by request_date desc,request_id desc),'[]') into total_count,rows from pg;
 end if;
 return jsonb_build_object('status','ok','operation',op,'scope',key,'location',coalesce(loc->>'name','All authorized locations'),'as_of',today,'invoice',inv,'total',total_count,'invoice_count',match_count,'totals',totals,'location_breakdown',breakdown,'items',rows,'page',p_page,'page_size',size,'has_more',offs+size<total_count);
end $$;
 then lower(coalesce(i.customer_id,''))=lower(q) else strpos(lower(coalesce(i.customer_name_snapshot,'')),lower(q))>0 or strpos(lower(coalesce(c.customer_name,'')),lower(q))>0 or lower(coalesce(i.customer_id,''))=lower(q) or strpos(lower(i.invoice_no),lower(q))>0 or (char_length(q)>=3 and regexp_replace(lower(coalesce(c.customer_name,'')),'[[:space:][:punct:]​]+','','g')=regexp_replace(lower(q),'[[:space:][:punct:]​]+','','g')) end))
    and (inv='' or lower(btrim(i.invoice_no))=lower(inv))
    and (d1 is null or (case when p_date_by='due' then i.due_date else i.invoice_date end)>=d1)
    and (d2 is null or (case when p_date_by='due' then i.due_date else i.invoice_date end)<=d2)
    and (mn is null or i.outstanding>=mn) and (mx is null or i.outstanding<=mx)
 ), filtered as materialized (select * from base where p_status='all' or lower(ar_status)=p_status),
 sums as (select currency,count(*) invoice_count,count(distinct customer_id) customer_count,sum(outstanding) outstanding,sum(grand_total) grand_total,sum(amount_paid) amount_paid,count(*) filter(where ar_status='Overdue') overdue_count,coalesce(sum(outstanding) filter(where ar_status='Overdue'),0) overdue,coalesce(sum(outstanding) filter(where ar_status='Processing'),0) processing from filtered group by currency),
 location_sums as (select location_code, max(location_name) location_name,currency,count(*) invoice_count,count(distinct customer_id) customer_count,sum(outstanding) outstanding,sum(grand_total) grand_total,sum(amount_paid) amount_paid,coalesce(sum(outstanding) filter(where ar_status='Overdue'),0) overdue,coalesce(sum(outstanding) filter(where ar_status='Processing'),0) processing,count(*) filter(where ar_status='Overdue') overdue_count from filtered where op='summary' group by location_code,currency),
 grouped as (
 select currency,case op when 'customers' then coalesce(customer_id,'') when 'locations' then location_code else aging end group_key,
 case op when 'customers' then max(customer) when 'locations' then max(location_name) else max(aging) end name,
 count(*) invoice_count,sum(outstanding) outstanding,min(invoice_date) first_invoice_date,max(invoice_date) last_invoice_date
 from filtered where op in ('customers','locations','aging')
 group by currency,case op when 'customers' then coalesce(customer_id,'') when 'locations' then location_code else aging end 
 ), gp as(select * from grouped order by currency,outstanding desc,group_key limit size offset offs),
 ip as(select filtered.*,sum(outstanding) over(partition by customer_id,currency) customer_outstanding,count(*) over(partition by customer_id,currency) customer_invoice_count from filtered order by customer_id,invoice_date,invoice_no,invoice_id limit size offset offs)
 select (select count(*) from filtered),coalesce((select jsonb_agg(to_jsonb(sums) order by currency) from sums),'[]'),
 case when op in ('customers','locations','aging') then coalesce((select jsonb_agg(to_jsonb(gp) order by currency,outstanding desc,group_key) from gp),'[]') when op in ('invoices','invoice') then coalesce((select jsonb_agg(to_jsonb(ip)-'invoice_id'-'request_id' order by invoice_date,invoice_no,invoice_id) from ip),'[]') else '[]'::jsonb end,
 case when op in ('customers','locations','aging') then (select count(*) from grouped) else (select count(*) from filtered) end,
 (select min(invoice_id) from filtered),
 coalesce((select jsonb_agg(to_jsonb(location_sums) order by location_code,currency) from location_sums),'[]'::jsonb)
 into match_count,totals,rows,total_count,iid,breakdown;
 if op in ('invoice','payments','requests') and match_count>1 then return jsonb_build_object('status','ambiguous_invoice','matches',match_count);end if;
 if op in ('invoice','payments','requests') and match_count=0 then return jsonb_build_object('status','no_open_invoice','scope',key);end if;
 if op='requests' and not exists(select 1 from public.bb_serey_users u join public.app_user_module_access m on m.user_id=u.user_id where u.telegram_user_id=p_telegram and lower(m.module_key)='accounts_receivable' and m.can_approve) then return jsonb_build_object('status','approval_required');end if;
 if op='payments' then
  -- Report invoice allocation, never the full value of a shared payment.
  with v as(
   select p.payment_date,p.payment_method,p.bank_payment,p.currency payment_currency,x.currency,sum(x.applied_amount) applied_amount,p.payment_id,coalesce(p.approved_by_name_snapshot,p.entered_by_name_snapshot,'') approved_by
   from public.payments p join public.payment_allocations x on x.payment_id=p.payment_id where x.invoice_id=iid
   group by p.payment_date,p.payment_method,p.bank_payment,p.currency,x.currency,p.payment_id,p.approved_by_name_snapshot,p.entered_by_name_snapshot
   union all
   select p.payment_date,p.payment_method,p.bank_payment,p.currency,p.currency,p.amount,p.payment_id,coalesce(p.approved_by_name_snapshot,p.entered_by_name_snapshot,'')
   from public.payments p where p.invoice_id=iid and not exists(select 1 from public.payment_allocations x where x.payment_id=p.payment_id)
   ),pg as(select * from v order by payment_date desc,payment_id desc,currency limit size offset offs)
   select (select count(*) from v),coalesce(jsonb_agg(to_jsonb(pg)-'payment_id' order by payment_date desc,payment_id desc,currency),'[]') into total_count,rows from pg;
 elsif op='requests' then
  with v as(select r.request_id,r.request_date,r.status,r.payment_method,r.request_type,r.requested_by_name_snapshot requested_by,r.reviewed_by_name_snapshot reviewed_by,r.reviewed_at,x.currency,sum(x.requested_amount) requested_amount
   from public.ar_request_allocations x join public.ar_payment_requests r on r.request_id=x.request_id where x.invoice_id=iid group by r.request_id,r.request_date,r.status,r.payment_method,r.request_type,r.requested_by_name_snapshot,r.reviewed_by_name_snapshot,r.reviewed_at,x.currency),
   pg as(select * from v order by request_date desc,request_id desc limit size offset offs)
   select (select count(*) from v),coalesce(jsonb_agg(to_jsonb(pg)-'request_id' order by request_date desc,request_id desc),'[]') into total_count,rows from pg;
 end if;
 return jsonb_build_object('status','ok','operation',op,'scope',key,'location',coalesce(loc->>'name','All authorized locations'),'as_of',today,'invoice',inv,'total',total_count,'invoice_count',match_count,'totals',totals,'location_breakdown',breakdown,'items',rows,'page',p_page,'page_size',size,'has_more',offs+size<total_count);
end $$;
