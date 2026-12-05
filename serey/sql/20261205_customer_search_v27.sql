-- Name resolution is advisory only. Never automatically select a phonetic match.
create function public.bb_serey_ar_customer_candidates(p_telegram text,p_scope text,p_location text,p_query text,p_variants text[] default '{}',p_hint text default '')
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare s jsonb; a jsonb; lc text; n int; hint text; terms text[]; q text; result jsonb;
begin
 if p_scope is null or p_scope not in ('all','your','support') or char_length(coalesce(p_query,'')) not between 2 and 120 or cardinality(coalesce(p_variants,'{}'))>5 or exists(select 1 from unnest(coalesce(p_variants,'{}')) v where v is null or char_length(v) not between 2 and 120) or char_length(coalesce(p_location,''))>150 or char_length(coalesce(p_hint,''))>150 then return jsonb_build_object('status','invalid');end if;
 s:=public.bb_serey_ar_scope(p_telegram);a:=s->p_scope;
 if a->>'live' is distinct from 'true' then return jsonb_build_object('status','denied');end if;
 if coalesce(p_location,'')<>'' then
  select count(*),min(x->>'code') into n,lc from jsonb_array_elements(a->'locations') x where lower(x->>'code')=lower(btrim(p_location)) or lower(x->>'name')=lower(btrim(p_location));
  if n<>1 then return jsonb_build_object('status','location_denied');end if;
 end if;
 select min(x->>'code') into hint from jsonb_array_elements(a->'locations') x where lower(x->>'code')=lower(btrim(coalesce(p_hint,''))) or lower(x->>'name')=lower(btrim(coalesce(p_hint,'')));
 q:=lower(btrim(p_query));
 terms:=array(select distinct lower(btrim(v)) from unnest(array[p_query]||coalesce(p_variants,'{}')) v where char_length(btrim(v))>=2);
 with candidates as (
 select c.customer_id,c.customer_name,c.location_code,coalesce(l.location_name,c.location_code) location_name,
 case when lower(btrim(c.customer_id))=q or lower(btrim(c.customer_name))=q then 100
 when regexp_replace(lower(c.customer_name),'[[:space:][:punct:]​]+','','g')=regexp_replace(q,'[[:space:][:punct:]​]+','','g') then 95
 when exists(select 1 from unnest(terms) t where lower(btrim(c.customer_name))=t or regexp_replace(lower(c.customer_name),'[[:space:][:punct:]​]+','','g')=regexp_replace(t,'[[:space:][:punct:]​]+','','g')) then 85
 when exists(select 1 from unnest(terms) t where char_length(t)>=3 and strpos(lower(c.customer_name),t)>0) then 70
 when exists(select 1 from unnest(terms) t cross join lateral regexp_split_to_table(t,'[[:space:][:punct:]]+') w where char_length(w)>=3 and strpos(lower(c.customer_name),w)>0) then 30
 else 0 end score
 from public.customers c left join public.locations l on l.location_code=c.location_code
 where exists(select 1 from jsonb_array_elements(a->'locations') z where lower(z->>'code')=lower(c.location_code)) and (lc is null or lower(c.location_code)=lower(lc))
 ), ranked as(select * from candidates where score>0 order by score desc,(location_code=hint) desc nulls last,customer_name,customer_id limit 6)
 select coalesce(jsonb_agg(to_jsonb(ranked) order by score desc,(location_code=hint) desc nulls last,customer_name,customer_id),'[]'::jsonb) into result from ranked;
 return jsonb_build_object('status','ok','items',result);
end $$;
revoke all on function public.bb_serey_ar_customer_candidates(text,text,text,text,text[],text) from public,anon,authenticated;
grant execute on function public.bb_serey_ar_customer_candidates(text,text,text,text,text[],text) to service_role;
