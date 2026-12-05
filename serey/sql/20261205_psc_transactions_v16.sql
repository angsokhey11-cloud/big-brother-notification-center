create function public.bb_serey_psc_transactions(p_telegram text,p_location text,p_date text,p_kind text,p_query text,p_product text,p_page int default 1,p_report text default '')
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare s jsonb; loc jsonb; lcode text; lname text; matches int; d date; today date:=(now() at time zone 'Asia/Phnom_Penh')::date; r public.physical_stock_reports_v2%rowtype; items jsonb; n int; q text:=btrim(coalesce(p_query,'')); prod text:=btrim(coalesce(p_product,'')); rn text:=btrim(coalesce(p_report,'')); page_size constant int:=5; start_row int; report_count int;
begin
 s:=public.bb_serey_psc_scope(p_telegram);
 if s->>'ok' is distinct from 'true' or s->>'live' is distinct from 'true' then return jsonb_build_object('status','denied');end if;
 if p_kind is null or p_kind not in ('all','in','out','add') or char_length(q)>100 or char_length(prod)>100 or char_length(coalesce(p_location,''))>150 or p_page is null or p_page not between 1 and 200 or (rn<>'' and rn!~'^[0-9]{1,18}$') then return jsonb_build_object('status','invalid');end if;
 if coalesce(p_date,'')='' then d:=today;else
  if p_date!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return jsonb_build_object('status','invalid_date');end if;
  begin d:=p_date::date; exception when datetime_field_overflow or invalid_datetime_format then return jsonb_build_object('status','invalid_date');end;
 end if;
 if d>today then return jsonb_build_object('status','invalid_date');end if;
 select count(*),jsonb_agg(x)->0 into matches,loc from jsonb_array_elements(s->'locations') x where btrim(coalesce(p_location,''))='' or lower(x->>'code')=lower(btrim(p_location)) or lower(x->>'name')=lower(btrim(p_location));
 if matches<>1 then return jsonb_build_object('status',case when matches=0 then 'location_denied' else 'choose_location' end);end if;
 lcode:=loc->>'code';lname:=loc->>'name';
 -- Match the report selected by date, never silently merge active and closed reports.
 if rn<>'' then
  select * into r from public.physical_stock_reports_v2 where location_code=lcode and report_no=rn::bigint and deleted_at is null;
  if not found then return jsonb_build_object('status','report_unavailable');end if;
  if coalesce(p_date,'')='' then d:=coalesce(r.closed_date,today);end if;
  if d<r.opened_date or d>coalesce(r.closed_date,today) then return jsonb_build_object('status','date_outside_report');end if;
 else
  select count(*) into report_count from public.physical_stock_reports_v2 where location_code=lcode and deleted_at is null and opened_date<=d and (closed_date is null or closed_date>=d);
  if report_count=0 then return jsonb_build_object('status','no_report_for_date','location',lname,'date',d);end if;
  if report_count>1 then
   -- On the current day, use the active report as in the default Stock Preview.
   select * into r from public.physical_stock_reports_v2 where location_code=lcode and deleted_at is null and closed_at is null and opened_date<=d and d=today order by report_no desc limit 1;
   if not found then return jsonb_build_object('status','choose_report','location',lname,'date',d,'reports',(select coalesce(jsonb_agg(z.report_no order by z.report_no desc),'[]'::jsonb) from (select report_no from public.physical_stock_reports_v2 where location_code=lcode and deleted_at is null and opened_date<=d and (closed_date is null or closed_date>=d) order by report_no desc limit 20) z));end if;
  else select * into r from public.physical_stock_reports_v2 where location_code=lcode and deleted_at is null and opened_date<=d and (closed_date is null or closed_date>=d);end if;
 end if;
 start_row:=(p_page-1)*page_size;
 with matching as (
 select m.id,m.working_date,m.created_at,m.movement_type,m.reference,m.lines
 from public.physical_stock_movements_v1 m
 where m.report_id=r.id and m.location_code=lcode and m.working_date=d and m.voided_at is null
 and (p_kind='all' or m.movement_type=p_kind)
 and (q='' or strpos(lower(coalesce(m.reference,'')),lower(q))>0 or (q~*'^(INV[[:space:]]*[:-][[:space:]]*)?[0-9]{1,40}$' and public.bb_psc_invoice_key_v2(m.reference)=public.bb_psc_invoice_key_v2('INV:'||regexp_replace(q,'^INV[[:space:]]*[:-][[:space:]]*','','i'))))
 and (prod='' or exists(select 1 from jsonb_array_elements(m.lines) x left join public.products p on p.product_code=x->>'product_code' where lower(x->>'product_code')=lower(prod) or strpos(lower(coalesce(p.product_name,'')),lower(prod))>0))
 ), page_rows as (select * from matching order by created_at desc,id desc limit page_size offset start_row)
 select (select count(*) from matching),coalesce(jsonb_agg(jsonb_build_object('date',m.working_date,'kind',m.movement_type,'reference',left(m.reference,180),'reference_truncated',char_length(m.reference)>180,'line_count',jsonb_array_length(m.lines),'lines',(select coalesce(jsonb_agg(jsonb_build_object('code',x.v->>'product_code','name',coalesce(p.product_name,x.v->>'product_code'),'qty',x.v->'qty','unit',coalesce(p.unit,'')) order by x.ord),'[]'::jsonb) from (select v,ord from jsonb_array_elements(m.lines) with ordinality a(v,ord) limit 6) x left join public.products p on p.product_code=x.v->>'product_code')) order by m.created_at desc,m.id desc),'[]'::jsonb)
 into n,items from page_rows m;
 return jsonb_build_object('status','ok','operation','transactions','location',lname,'date',d,'report',r.report_no,'report_state',case when r.closed_at is null then 'active' else 'closed' end,'kind',p_kind,'page',p_page,'page_size',page_size,'items',items,'total',n,'has_more',start_row+page_size<n);
end $$;
revoke all on function public.bb_serey_psc_transactions(text,text,text,text,text,text,int,text) from public,anon,authenticated;
grant execute on function public.bb_serey_psc_transactions(text,text,text,text,text,text,int,text) to service_role;
update public.bb_serey_data_readers set description='Physical tracking ledger: remaining quantities, exact Stock Out invoice checks and dated Recorded Transactions; not warehouse or batch accounting stock' where module_key='route.physical-stock-control';
