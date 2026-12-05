create or replace function public.bb_serey_psc_full_read(p_telegram text,p_operation text,p_location text,p_date text default '',p_end text default '',p_kind text default 'all',p_query text default '',p_product text default '',p_page int default 1,p_report text default '',p_deleted boolean default false)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare s jsonb; loc jsonb; lc text; ln text; matches int; today date:=(now() at time zone 'Asia/Phnom_Penh')::date; d date; e date; r public.physical_stock_reports_v2%rowtype; q text:=btrim(coalesce(p_query,'')); prod text:=btrim(coalesce(p_product,'')); rn text:=btrim(coalesce(p_report,'')); op text:=p_operation; size int:=5; offst int; n bigint; items jsonb:='[]'; meta jsonb:='{}'; own boolean; v_status text; c public.physical_stock_counts_v1%rowtype;
begin
 s:=public.bb_serey_psc_scope(p_telegram);
 if s->>'ok' is distinct from 'true' or s->>'live' is distinct from 'true' then return jsonb_build_object('status','denied');end if;
 if op is null or op not in ('reports','recycle','summary','daily','opening','closing','remaining','verification','verification_history','transactions','corrections','transaction_lines','correction_lines','opening_products') or p_kind is null or p_kind not in ('all','in','out','add') or p_page is null or p_page not between 1 and 2000 or char_length(q)>100 or char_length(prod)>100 or char_length(coalesce(p_location,''))>150 or (rn<>'' and rn!~'^[0-9]{1,18}$') or p_deleted is null then return jsonb_build_object('status','invalid');end if;
 select count(*),jsonb_agg(x)->0 into matches,loc from jsonb_array_elements(s->'locations') x where btrim(coalesce(p_location,''))='' or lower(x->>'code')=lower(btrim(p_location)) or lower(x->>'name')=lower(btrim(p_location));
 if matches<>1 then return jsonb_build_object('status',case when matches=0 then 'location_denied' else 'choose_location' end);end if;
 lc:=loc->>'code';ln:=loc->>'name';
 select exists(select 1 from public.bb_serey_users u join public.app_users a on a.user_id=u.user_id where u.telegram_user_id=p_telegram and u.owner and u.status='active' and a.active and a.role='admin') into own;
 if (op='recycle' or p_deleted) and not own then return jsonb_build_object('status','denied');end if;
 if p_deleted and op not in ('recycle','reports') and rn='' then return jsonb_build_object('status','report_required');end if;
 if coalesce(p_date,'')<>'' and p_date!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or coalesce(p_end,'')<>'' and p_end!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return jsonb_build_object('status','invalid_date');end if;
 begin d:=nullif(p_date,'')::date;e:=nullif(p_end,'')::date; exception when datetime_field_overflow or invalid_datetime_format then return jsonb_build_object('status','invalid_date');end;
 if d>today or e>today or (e is not null and (d is null or e<d)) or (e is not null and e-d>366) then return jsonb_build_object('status','invalid_date');end if;
 if e is not null and op not in ('transactions','corrections','transaction_lines','correction_lines','verification_history','reports','recycle') then return jsonb_build_object('status','invalid_date');end if;
 if op in ('reports','recycle') then
  size:=8;offst:=(p_page-1)*size;
  with a as (select rr.report_no,rr.opened_date,rr.closed_date,rr.opened_at,rr.closed_at,rr.deleted_at,case when op='recycle' then left(rr.delete_reason,2000) end delete_reason,
    case when rr.deleted_at is not null then 'deleted' when rr.closed_at is null then 'active' else 'closed' end state,
    (select pr.report_no from public.physical_stock_reports_v2 pr where pr.id=rr.prior_report_id and pr.location_code=lc and (pr.deleted_at is null or own)) prior_report,
    (select nx.report_no from public.physical_stock_reports_v2 nx where nx.prior_report_id=rr.id and nx.location_code=lc and (nx.deleted_at is null or own) order by nx.report_no limit 1) next_report,
    case when op='recycle' then not exists(select 1 from public.physical_stock_reports_v2 nx where nx.prior_report_id=rr.id) end can_purge
    from public.physical_stock_reports_v2 rr where rr.location_code=lc and ((op='recycle' and rr.deleted_at is not null and rr.closed_at is not null) or (op='reports' and rr.deleted_at is null))
    and (rn='' or rr.report_no=rn::bigint) and (op='recycle' or q='' or q='all' or (q='active' and rr.closed_at is null) or (q='closed' and rr.closed_at is not null)) and (d is null or coalesce(rr.closed_date,today)>=d) and (coalesce(e,d) is null or rr.opened_date<=coalesce(e,d))),
    pg as (select * from a order by report_no desc limit size offset offst)
  select (select count(*) from a),coalesce(jsonb_agg(to_jsonb(pg) order by report_no desc),'[]'::jsonb) into n,items from pg;
 elsif op='opening_products' then
  if s->>'create' is distinct from 'true' then return jsonb_build_object('status','denied');end if;
  size:=10;offst:=(p_page-1)*size;
  with a as (select distinct p.product_code code,p.product_name name,p.unit from public.bb_stock_balance_zero_cost_v1_internal() b join public.products p on p.product_code=b.product_code where p.active and p.track_stock and coalesce(b.warehouse_purchased,0)+coalesce(b.warehouse_zero_cost,0)>0 and (prod='' or lower(p.product_code)=lower(prod) or strpos(lower(p.product_name),lower(prod))>0)),pg as(select * from a order by code limit size offset offst)
  select (select count(*) from a),coalesce(jsonb_agg(to_jsonb(pg) order by code),'[]'::jsonb) into n,items from pg;
 elsif op in ('transactions','corrections','transaction_lines','correction_lines','verification_history') then
  if rn<>'' then
   select * into r from public.physical_stock_reports_v2 rr where rr.location_code=lc and rr.report_no=rn::bigint and ((not p_deleted and rr.deleted_at is null) or (p_deleted and rr.deleted_at is not null));
   if not found then return jsonb_build_object('status','report_unavailable');end if;
   d:=coalesce(d,r.closed_date,today);e:=coalesce(e,d);
   if d<r.opened_date or e>coalesce(r.closed_date,today) then return jsonb_build_object('status','date_outside_report');end if;
  else
   d:=coalesce(d,today);e:=coalesce(e,d);
  end if;
  if op='verification_history' then
   size:=5;offst:=(p_page-1)*size;
   with a as (select cc.id,cc.working_date,cc.created_at,rr.report_no,left(cc.explanation,2000) explanation,char_length(cc.explanation)>2000 explanation_truncated,cc.ledger_version=public.bb_psc_version_v2(rr.id,cc.working_date) is_current,x.key code,coalesce(p.product_name,x.key) name,coalesce(p.unit,'') unit,(x.value::text)::numeric actual,coalesce((cc.expected->>x.key)::numeric,0) expected
    from public.physical_stock_counts_v1 cc join public.physical_stock_reports_v2 rr on rr.id=cc.report_id and rr.location_code=lc cross join lateral jsonb_each(cc.counted) x left join public.products p on p.product_code=x.key
    where cc.location_code=lc and ((not p_deleted and rr.deleted_at is null) or (p_deleted and rr.deleted_at is not null)) and (rn='' or rr.report_no=rn::bigint) and cc.working_date between d and e and (prod='' or lower(x.key)=lower(prod) or strpos(lower(coalesce(p.product_name,'')),lower(prod))>0)),pg as(select * from a order by working_date desc,created_at desc,id desc,code limit size offset offst)
   select (select count(*) from a),coalesce(jsonb_agg(to_jsonb(pg)-'id'||jsonb_build_object('difference',actual-expected) order by working_date desc,created_at desc,id desc,code),'[]'::jsonb) into n,items from pg;
  else
   size:=case when op in ('transaction_lines','correction_lines') then 8 else 5 end;offst:=(p_page-1)*size;
   with a as (select m.id,rr.report_no,m.working_date,m.created_at,m.movement_type kind,left(m.reference,2000) reference,char_length(m.reference)>2000 reference_truncated,m.voided_at,left(m.void_reason,2000) void_reason,char_length(m.void_reason)>2000 void_reason_truncated,m.lines,
      case when rr.deleted_at is not null then 'deleted' when rr.closed_at is null then 'active' else 'closed' end report_state
    from public.physical_stock_movements_v1 m join public.physical_stock_reports_v2 rr on rr.id=m.report_id and rr.location_code=lc where m.location_code=lc and ((not p_deleted and rr.deleted_at is null) or (p_deleted and rr.deleted_at is not null)) and (rn='' or rr.report_no=rn::bigint) and m.working_date between d and e and (case when op in ('corrections','correction_lines') then m.voided_at is not null else m.voided_at is null end) and (p_kind='all' or m.movement_type=p_kind)
    and (q='' or strpos(lower(coalesce(m.reference,'')),lower(q))>0 or (q~*'^(INV[[:space:]]*[:-][[:space:]]*)?[0-9]{1,40}$' and public.bb_psc_invoice_key_v2(m.reference)=public.bb_psc_invoice_key_v2('INV:'||regexp_replace(q,'^INV[[:space:]]*[:-][[:space:]]*','','i'))))
    and (prod='' or exists(select 1 from jsonb_array_elements(m.lines) x left join public.products p on p.product_code=x->>'product_code' where lower(x->>'product_code')=lower(prod) or strpos(lower(coalesce(p.product_name,'')),lower(prod))>0))),
   flattened as (select a.*,x.v,x.ord from a cross join lateral jsonb_array_elements(a.lines) with ordinality x(v,ord) where op in ('transaction_lines','correction_lines')),
   pg as(select * from a where op not in ('transaction_lines','correction_lines') order by working_date desc,created_at desc,id desc limit size offset offst),
   lp as(select * from flattened order by working_date desc,created_at desc,id desc,ord limit size offset offst)
   select case when op in ('transaction_lines','correction_lines') then (select count(*) from flattened) else (select count(*) from a) end,
   case when op in ('transaction_lines','correction_lines') then (select coalesce(jsonb_agg((to_jsonb(lp)-'id'-'lines'-'v'-'ord')||jsonb_build_object('line',lp.ord,'code',lp.v->>'product_code','name',coalesce(p.product_name,lp.v->>'product_code'),'qty',lp.v->'qty','unit',coalesce(p.unit,'')) order by lp.working_date desc,lp.created_at desc,lp.id desc,lp.ord),'[]'::jsonb) from lp left join public.products p on p.product_code=lp.v->>'product_code')
   else (select coalesce(jsonb_agg((to_jsonb(pg)-'id'-'lines')||jsonb_build_object('line_count',jsonb_array_length(pg.lines),'lines',(select coalesce(jsonb_agg(jsonb_build_object('code',x.v->>'product_code','name',coalesce(p.product_name,x.v->>'product_code'),'qty',x.v->'qty','unit',coalesce(p.unit,'')) order by x.ord),'[]'::jsonb) from (select v,ord from jsonb_array_elements(pg.lines) with ordinality a(v,ord) limit 6) x left join public.products p on p.product_code=x.v->>'product_code')) order by working_date desc,created_at desc,id desc),'[]'::jsonb) from pg) end into n,items;
   meta:='{}'::jsonb;
  end if;
 else
  if rn<>'' then select * into r from public.physical_stock_reports_v2 rr where rr.location_code=lc and rr.report_no=rn::bigint and ((not p_deleted and rr.deleted_at is null) or (p_deleted and rr.deleted_at is not null));
  elsif d is null then select * into r from public.physical_stock_reports_v2 rr where rr.location_code=lc and rr.closed_at is null and rr.deleted_at is null;
  else
   select count(*) into matches from public.physical_stock_reports_v2 rr where rr.location_code=lc and rr.deleted_at is null and rr.opened_date<=d and coalesce(rr.closed_date,today)>=d;
   if matches>1 then return jsonb_build_object('status','choose_report','reports',(select jsonb_agg(rr.report_no order by rr.report_no desc) from public.physical_stock_reports_v2 rr where rr.location_code=lc and rr.deleted_at is null and rr.opened_date<=d and coalesce(rr.closed_date,today)>=d));end if;
   select * into r from public.physical_stock_reports_v2 rr where rr.location_code=lc and rr.deleted_at is null and rr.opened_date<=d and coalesce(rr.closed_date,today)>=d;
  end if;
  if r.id is null then return jsonb_build_object('status',case when rn<>'' then 'report_unavailable' when d is null then 'no_active_report' else 'no_report_for_date' end,'location',ln,'date',coalesce(d,today));end if;
  d:=coalesce(d,r.closed_date,today);e:=d;
  if d<r.opened_date or d>coalesce(r.closed_date,today) then return jsonb_build_object('status','date_outside_report');end if;
  meta:=jsonb_build_object('report',r.report_no,'report_state',case when r.deleted_at is not null then 'deleted' when r.closed_at is null then 'active' else 'closed' end,'opened_date',r.opened_date,'closed_date',r.closed_date,
   'prior_report',(select pr.report_no from public.physical_stock_reports_v2 pr where pr.id=r.prior_report_id and pr.location_code=lc and (pr.deleted_at is null or own)),
   'next_report',(select nx.report_no from public.physical_stock_reports_v2 nx where nx.prior_report_id=r.id and nx.location_code=lc and (nx.deleted_at is null or own) order by nx.report_no limit 1));
  if op='closing' and r.closed_at is not null then d:=r.closed_date;e:=d;end if;
  if op='opening' then d:=r.opened_date;e:=d;end if;
  if op='verification' then
   select * into c from public.physical_stock_counts_v1 cc where cc.report_id=r.id and cc.location_code=lc and cc.working_date=d order by cc.created_at desc,cc.id desc limit 1;
   if c.id is null then v_status:='not_verified';n:=0;
   else
    v_status:=case when c.ledger_version is distinct from public.bb_psc_version_v2(r.id,d) then 'reverification_required' when exists(select 1 from jsonb_each(c.counted) x where (x.value::text)::numeric<>coalesce((c.expected->>x.key)::numeric,0)) then 'discrepancy' else 'verified' end;
    size:=8;offst:=(p_page-1)*size;
    with a as(select x.key code,coalesce(p.product_name,x.key) name,coalesce(p.unit,'') unit,(x.value::text)::numeric actual,coalesce((c.expected->>x.key)::numeric,0) expected from jsonb_each(c.counted) x left join public.products p on p.product_code=x.key where prod='' or lower(x.key)=lower(prod) or strpos(lower(coalesce(p.product_name,'')),lower(prod))>0),pg as(select * from a order by code limit size offset offst)
    select (select count(*) from a),coalesce(jsonb_agg(to_jsonb(pg)||jsonb_build_object('difference',actual-expected) order by code),'[]'::jsonb) into n,items from pg;
    meta:=meta||jsonb_build_object('recorded_at',c.created_at,'explanation',left(c.explanation,2000),'explanation_truncated',char_length(c.explanation)>2000);
   end if;
   meta:=meta||jsonb_build_object('verification_status',v_status);
  else
   size:=8;offst:=(p_page-1)*size;
   with curr as(select * from public.bb_psc_summary_v2(r.id,d)),prev as(select * from public.bb_psc_summary_v2(r.id,d-1)),
   a as(select z.product_code code,coalesce(p.product_name,z.product_code) name,coalesce(p.unit,'') unit,
      case when op='daily' then coalesce(v.closing,0) else z.opening end opening,
      case when op='daily' then z.stock_in-coalesce(v.stock_in,0) else z.stock_in end stock_in,
      case when op='daily' then z.stock_out-coalesce(v.stock_out,0) else z.stock_out end stock_out,
      case when op='daily' then z.additional-coalesce(v.additional,0) else z.additional end additional,
      z.closing remaining,case when r.closed_at is not null then coalesce((r.closing->>z.product_code)::numeric,0) else null end saved_closing
      from curr z left join prev v on v.product_code=z.product_code left join public.products p on p.product_code=z.product_code
      where (prod='' or lower(z.product_code)=lower(prod) or strpos(lower(coalesce(p.product_name,'')),lower(prod))>0)
      and (op<>'remaining' or prod<>'' or z.closing<>0)),
   pg as(select * from a order by code limit size offset offst)
   select (select count(*) from a),coalesce(jsonb_agg(to_jsonb(pg) order by code),'[]'::jsonb) into n,items from pg;
  end if;
 end if;
 return jsonb_build_object('status','ok','operation',op,'location',ln,'location_code',lc,'date',d,'end',e,'kind',p_kind,'page',p_page,'page_size',size,'total',coalesce(n,0),'has_more',((p_page-1)*size+size)<coalesce(n,0),'items',items)||meta;
end $$;
