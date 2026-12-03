begin;
create table private.bb_invoice_dispatch_state_v1 (
 kind text primary key check(kind in ('vision','delivery')),
 request_id bigint not null,
 dispatched_at timestamptz not null
);
alter table private.bb_invoice_dispatch_state_v1 enable row level security;
revoke all on private.bb_invoice_dispatch_state_v1 from public,anon,authenticated,service_role;
create function private.bb_invoice_dispatch_v1(p_kind text) returns bigint
language plpgsql security invoker set search_path='' as $fn$
declare prev record; response record; req bigint; endpoint text; payload jsonb; secret text;
begin
 if p_kind not in ('vision','delivery') then raise exception 'Invalid dispatch';end if;
 if not pg_try_advisory_xact_lock(hashtextextended('bb_invoice_dispatch_v1:'||p_kind,0)) then return null;end if;
 if p_kind='vision' then
  if not exists(select 1 from public.bb_invoice_photo_review_batches b join public.bb_invoice_photo_routes r on r.route_id=b.route_id where b.expires_at>now() and ((b.status='collecting' and r.active and b.last_received_at<now()-r.idle_seconds*interval '1 second' and exists(select 1 from public.bb_invoice_photo_queue q where q.review_batch_id=b.batch_id)) or b.status='ai_processing' or (b.status='awaiting_review' and b.review_notice_sent_at is null))) then return null;end if;
  endpoint:='bb-invoice-photo-finalizer';payload:='{}';
 else
  if not exists(select 1 from public.bb_invoice_photo_review_batches b where b.status in ('approved','delivering') and b.expires_at>now() and not exists(select 1 from public.bb_invoice_photo_delivery_albums a where a.batch_id=b.batch_id and a.status='sending' and a.updated_at>now()-interval '3 minutes')) then return null;end if;
  endpoint:='bb-invoice-photo-review';payload:='{"action":"delivery_tick"}';
 end if;
 select * into prev from private.bb_invoice_dispatch_state_v1 where kind=p_kind;
 if found and prev.dispatched_at>clock_timestamp()-interval '450 seconds' then
  select status_code,timed_out,error_msg into response from net._http_response where id=prev.request_id order by created desc limit 1;
  if not found or response.timed_out is distinct from false or response.error_msg is not null or response.status_code is null or response.status_code in (502,503,504) then return null;end if;
 end if;
 select c.secret into secret from public.bb_telegram_inbound_config c where config_key='telegram_main';
 if coalesce(secret,'')='' then raise exception 'Missing dispatch authorization';end if;
 req:=net.http_post(url:='https://sjfhlaclgmkwwofzstok.supabase.co/functions/v1/'||endpoint,headers:=jsonb_build_object('Content-Type','application/json','X-Telegram-Bot-Api-Secret-Token',secret),body:=payload,timeout_milliseconds:=125000);
 insert into private.bb_invoice_dispatch_state_v1 values(p_kind,req,clock_timestamp()) on conflict(kind) do update set request_id=excluded.request_id,dispatched_at=excluded.dispatched_at;
 return req;
end $fn$;
revoke all on function private.bb_invoice_dispatch_v1(text) from public,anon,authenticated,service_role;
create function public.bb_invoice_photo_quick_approve_v1(p_batch uuid,p_reviewer text,p_notice_ms bigint) returns jsonb
language plpgsql security invoker set search_path='' as $fn$
declare b record; n int;
begin
 if current_user not in ('service_role','postgres') then raise exception 'Server only';end if;
 select * into b from public.bb_invoice_photo_review_batches where batch_id=p_batch and reviewer_telegram_user_id=p_reviewer and status='awaiting_review' and expires_at>now() for update;
 if not found or b.review_notice_sent_at is null or floor(extract(epoch from b.review_notice_sent_at)*1000)::bigint is distinct from p_notice_ms then return jsonb_build_object('ok',false,'reason','This approval is no longer current. Open the latest review.');end if;
 if not exists(select 1 from public.bb_telegram_assistant_admins a where a.telegram_user_id=p_reviewer) or not exists(select 1 from public.bb_invoice_photo_routes r where r.route_id=b.route_id and r.active and r.vision_mode='pilot' and r.reviewer_telegram_user_id=p_reviewer and r.source_chat_id=p_reviewer and r.source_thread_id=0 and r.intake_mode='private_forward_only' and r.review_mode='manual_all') then return jsonb_build_object('ok',false,'reason','Private reviewer authorization required.');end if;
 if not exists(select 1 from public.bb_invoice_photo_destinations d where d.route_id=b.route_id and d.active and d.telegram_chat_id=p_reviewer and d.telegram_thread_id=0) or not exists(select 1 from public.bb_invoice_photo_destinations d where d.route_id=b.route_id and d.active and d.telegram_chat_id like '-%') then return jsonb_build_object('ok',false,'reason','Both delivery destinations must be mapped.');end if;
 perform 1 from public.bb_invoice_photo_queue where review_batch_id=b.batch_id for update;
 select count(*) into n from public.bb_invoice_photo_queue where review_batch_id=b.batch_id;
 if n=0 or exists(select 1 from public.bb_invoice_photo_queue where review_batch_id=b.batch_id and (route_id is distinct from b.route_id or status is distinct from 'pending' or review_state not in ('confirmed','ai_proposed') or invoice_no is null or invoice_date is null or coalesce(vision_result->>'geometry','') in ('correction_pending','correction_running') or vision_result->>'date_check'='running')) then return jsonb_build_object('ok',false,'reason','Resolve all outstanding exceptions in review first.');end if;
 update public.bb_invoice_photo_review_batches set status='approved',approved_at=now(),approved_by_telegram_user_id=p_reviewer where batch_id=b.batch_id;
 return jsonb_build_object('ok',true,'count',n);
end $fn$;
revoke all on function public.bb_invoice_photo_quick_approve_v1(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.bb_invoice_photo_quick_approve_v1(uuid,text,bigint) to service_role;
do $change$
begin
 if exists(select 1 from public.bb_invoice_photo_review_batches where status in ('collecting','ai_processing','awaiting_review','approved','delivering','failed') and expires_at>now()) then raise exception 'Active batch: defer scheduler change';end if;
 perform cron.alter_job((select jobid from cron.job where jobname='bb_invoice_photo_idle_review'),schedule=>'10 seconds',command=>'select private.bb_invoice_dispatch_v1(''vision'');');
 perform cron.alter_job((select jobid from cron.job where jobname='bb_invoice_photo_album_delivery_v1'),schedule=>'10 seconds',command=>'select private.bb_invoice_dispatch_v1(''delivery'');');
end $change$;
commit;