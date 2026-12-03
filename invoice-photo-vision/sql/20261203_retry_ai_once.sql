create or replace function public.bb_invoice_photo_retry_ai(p_reviewer text,p_route_id bigint)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare b record; n integer; kept integer;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
 if not exists(select 1 from public.bb_telegram_assistant_admins where telegram_user_id=p_reviewer) or not exists(select 1 from public.bb_invoice_photo_routes where route_id=p_route_id and active and vision_mode='pilot' and reviewer_telegram_user_id=p_reviewer and source_chat_id=p_reviewer and source_thread_id=0 and intake_mode='private_forward_only') then return jsonb_build_object('ok',false,'reason','Private AI route is not enabled'); end if;
 perform pg_advisory_xact_lock(hashtextextended('bb_invoice_ai_retry:'||p_reviewer,0));
 select batch_id,status into b from public.bb_invoice_photo_review_batches where reviewer_telegram_user_id=p_reviewer and route_id=p_route_id and expires_at>now() and status in ('collecting','ai_processing','awaiting_review','approved','delivering','failed') order by created_at desc limit 1 for update;
 if not found or b.status<>'awaiting_review' then return jsonb_build_object('ok',false,'reason','No completed AI review batch available to retry (or already processing).'); end if;
 if exists(select 1 from public.bb_invoice_photo_delivery_albums where batch_id=b.batch_id) then return jsonb_build_object('ok',false,'reason','Delivery already started. AI retry is blocked.');end if;
 update public.bb_invoice_photo_queue set status='pending',vision_started_at=null,attempts=attempts+1
 where review_batch_id=b.batch_id and route_id=p_route_id and review_state='pending_review' and status='failed' and attempts=0 and edited_image_path is null and vision_result->>'provider'='gemini' and (vision_result->>'error' in ('VISION_REQUEST_INTERRUPTED','VISION_PROCESSING_FAILED') or vision_result#>>'{proposal,needs_review}'='true');
 get diagnostics n=row_count;
 if n=0 then return jsonb_build_object('ok',false,'reason','No eligible AI exceptions remain. Previously retried or conflicting invoices require review.');end if;
 select count(*) into kept from public.bb_invoice_photo_queue where review_batch_id=b.batch_id and review_state in ('ai_proposed','confirmed');
 update public.bb_invoice_photo_review_batches set status='ai_processing',review_notice_sent_at=null where batch_id=b.batch_id;
 return jsonb_build_object('ok',true,'count',n,'kept',kept);
end $fn$;
revoke all on function public.bb_invoice_photo_retry_ai(text,bigint) from public,anon,authenticated;
grant execute on function public.bb_invoice_photo_retry_ai(text,bigint) to service_role;