create table public.bb_serey_teaching_sessions(
 telegram_user_id text primary key references public.bb_serey_users(telegram_user_id) on delete cascade,
 actor uuid not null references auth.users(id),
 module_key text not null references public.app_module_catalog(module_key),
 base_revision integer not null, required_action text not null check(required_action in ('view','create','edit','approve')),
 draft_title text check(char_length(draft_title)<=180), draft_body text check(char_length(draft_body)<=6000),
 review_code text, revision integer not null default 1, expires_at timestamptz not null default now()+interval '2 hours'
);
create table public.bb_serey_knowledge_revisions(
 id bigint generated always as identity primary key, module_key text not null, revision integer not null,
 snapshot jsonb not null, actor uuid not null references auth.users(id), archived_at timestamptz not null default now()
);
alter table public.bb_serey_teaching_sessions enable row level security;
alter table public.bb_serey_knowledge_revisions enable row level security;
revoke all on public.bb_serey_teaching_sessions,public.bb_serey_knowledge_revisions from public,anon,authenticated;
grant select,insert,update,delete on public.bb_serey_teaching_sessions to service_role;
grant select,insert on public.bb_serey_knowledge_revisions to service_role;
grant usage,select on sequence public.bb_serey_knowledge_revisions_id_seq to service_role;
create function public.bb_serey_teach(p_telegram text,p_action text,p_target text default null,p_required text default null,p_revision integer default null,p_title text default null,p_body text default null,p_code text default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare u public.bb_serey_users%rowtype; t public.bb_serey_teaching_sessions%rowtype; k public.bb_serey_function_knowledge%rowtype; c public.app_module_catalog%rowtype; n int; result jsonb; req text; code text;
begin
 select * into u from public.bb_serey_users where telegram_user_id=p_telegram and owner and status='active' for update;
 if not found or u.user_id is null or not exists(select 1 from public.app_users where user_id=u.user_id and active and role='admin') or not exists(select 1 from public.bb_telegram_assistant_admins where telegram_user_id=p_telegram) or not exists(select 1 from public.bb_serey_settings where id=1 and enabled) then return jsonb_build_object('status','denied');end if;
 select * into t from public.bb_serey_teaching_sessions where telegram_user_id=p_telegram for update;
 if found and (t.expires_at<=now() or t.actor<>u.user_id) then delete from public.bb_serey_teaching_sessions where telegram_user_id=p_telegram; t:=null;end if;
 if p_action='cancel' then delete from public.bb_serey_teaching_sessions where telegram_user_id=p_telegram;return jsonb_build_object('status','cancelled');end if;
 if p_action='start' then
  if t.telegram_user_id is not null then return jsonb_build_object('status','session_exists','key',t.module_key);end if;
  select count(*) into n from public.app_module_catalog where active and manager_visible and module_key like 'route.%' and permission_level in ('ROUTE','SUBMENU') and (lower(module_key)=lower(btrim(p_target)) or lower(module_name)=lower(btrim(p_target)) or lower(menu_path)=lower(btrim(p_target)));
  if n<>1 then return jsonb_build_object('status','unknown_function');end if;
  select * into c from public.app_module_catalog where active and manager_visible and module_key like 'route.%' and permission_level in ('ROUTE','SUBMENU') and (lower(module_key)=lower(btrim(p_target)) or lower(module_name)=lower(btrim(p_target)) or lower(menu_path)=lower(btrim(p_target)));
  select * into k from public.bb_serey_function_knowledge where module_key=c.module_key;
  req:=coalesce(p_required,k.required_action,'approve');
  if req not in ('view','create','edit','approve') then return jsonb_build_object('status','invalid');end if;
  insert into public.bb_serey_teaching_sessions(telegram_user_id,actor,module_key,base_revision,required_action) values(p_telegram,u.user_id,c.module_key,coalesce(k.revision,0),req) returning * into t;
  insert into public.bb_serey_audit(actor,telegram_user_id,action) values(u.user_id,p_telegram,'teach:start:'||c.module_key);
 end if;
 if t.telegram_user_id is null then return jsonb_build_object('status','no_session');end if;
 select * into c from public.app_module_catalog where module_key=t.module_key and active and manager_visible and permission_level in ('ROUTE','SUBMENU');
 if not found then return jsonb_build_object('status','stale');end if;
 select * into k from public.bb_serey_function_knowledge where module_key=t.module_key;
 if coalesce(k.revision,0)<>t.base_revision then return jsonb_build_object('status','stale');end if;
 if p_action='draft' then
  if p_revision is distinct from t.revision then return jsonb_build_object('status','stale');end if;
  if coalesce(char_length(btrim(p_title)),0) not between 1 and 180 or coalesce(char_length(btrim(p_body)),0) not between 1 and 6000 then return jsonb_build_object('status','invalid');end if;
  code:=substr(replace(gen_random_uuid()::text,'-',''),1,12);
  update public.bb_serey_teaching_sessions set draft_title=btrim(p_title),draft_body=btrim(p_body),review_code=code,revision=revision+1,expires_at=now()+interval '2 hours' where telegram_user_id=p_telegram returning * into t;
 elsif p_action='approve' then
  if t.review_code is null or p_code is distinct from t.review_code or t.draft_body is null then return jsonb_build_object('status','invalid_code');end if;
  perform pg_advisory_xact_lock(hashtextextended('serey-guide:'||t.module_key,0));
  select * into k from public.bb_serey_function_knowledge where module_key=t.module_key for update;
  if coalesce(k.revision,0)<>t.base_revision then return jsonb_build_object('status','stale');end if;
  if k.module_key is not null then insert into public.bb_serey_knowledge_revisions(module_key,revision,snapshot,actor) values(k.module_key,k.revision,to_jsonb(k),u.user_id);end if;
  result:=public.bb_serey_knowledge_admin(u.user_id,'save',t.module_key,t.base_revision,t.draft_title,t.draft_body,left(coalesce(k.source_reference||' | ','')||'Owner teaching via verified private Telegram, '||(now() at time zone 'Asia/Phnom_Penh')::date::text,1500),t.required_action,null);
  if result->>'ok' is distinct from 'true' then raise exception 'Teaching save failed';end if;
  select revision into n from public.bb_serey_function_knowledge where module_key=t.module_key;
  result:=public.bb_serey_knowledge_admin(u.user_id,'state',t.module_key,n,null,null,null,null,'approved');
  if result->>'ok' is distinct from 'true' then raise exception 'Teaching approval failed';end if;
  insert into public.bb_serey_audit(actor,telegram_user_id,action) values(u.user_id,p_telegram,'teach:approved:'||t.module_key);
  delete from public.bb_serey_teaching_sessions where telegram_user_id=p_telegram;
  return jsonb_build_object('status','approved','key',t.module_key,'name',c.module_name);
 elsif p_action not in ('start','get','review') then return jsonb_build_object('status','invalid');end if;
 return jsonb_build_object('status','active','key',t.module_key,'name',c.module_name,'required_action',t.required_action,'revision',t.revision,'base_revision',t.base_revision,'base_title',k.title,'base_body',k.body,'base_status',k.status,'title',t.draft_title,'body',t.draft_body,'code',t.review_code);
end $$;
revoke all on function public.bb_serey_teach(text,text,text,text,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.bb_serey_teach(text,text,text,text,integer,text,text,text) to service_role;
