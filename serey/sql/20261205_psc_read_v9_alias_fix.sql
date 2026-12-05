create or replace function public.bb_serey_psc_read(p_telegram text,p_operation text,p_location text,p_query text)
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
 with rows as (select m.working_date,m.created_at,rr.report_no,rr.closed_at is null as active_report,substring(m.reference from '(?i)^INV[[:space:]]*[:-][[:space:]]*([0-9]{1,40})') invoice from public.physical_stock_movements_v1 m join public.physical_stock_reports_v2 rr on rr.id=m.report_id and rr.location_code=lcode where m.location_code=lcode and m.movement_type='out' and m.voided_at is null and rr.deleted_at is null and public.bb_psc_invoice_key_v2(m.reference)=ik), ranked as (select *,row_number() over(order by active_report desc,working_date desc,report_no desc,created_at desc) rn from rows)
 select coalesce(jsonb_agg(to_jsonb(ranked)-'rn'-'created_at' order by rn) filter(where rn<=8),'[]'::jsonb),count(*),coalesce(bool_or(active_report),false) into items,n,active_match from ranked;
 return jsonb_build_object('status','ok','operation','invoice','location',lname,'date',d,'invoice',ik,'items',items,'total',n,'active_match',active_match);
end $$;
