begin;
CREATE OR REPLACE FUNCTION public.bb_invoice_photo_receive(p_reviewer text, p_message_id bigint, p_file_id text, p_file_unique_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare route_row record; existing_batch record; photo_id bigint; already_there boolean:=false; created boolean:=false; total integer; retained_message bigint;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
 if p_reviewer !~ '^[0-9]{5,20}$' or p_message_id<1 or length(coalesce(p_file_id,''))<10
 then raise exception 'Invalid private incoming picture'; end if;
 select r.* into route_row from public.bb_invoice_photo_routes r
 where r.active=true and r.reviewer_telegram_user_id=p_reviewer
 and r.source_chat_id=p_reviewer and r.source_thread_id=0
 and r.review_mode='manual_all' and r.intake_mode='private_forward_only'
 and exists(select 1 from public.bb_telegram_assistant_admins a where a.telegram_user_id=p_reviewer)
 for update;
 if not found then raise exception 'Private photo review is not enabled for this account'; end if;
 select q.queue_id into photo_id from public.bb_invoice_photo_queue q
 where q.source_chat_id=p_reviewer and q.source_message_id=p_message_id;
 if found then return jsonb_build_object('ok',true,'duplicate',true,'first',false); end if;
 select b.* into existing_batch from public.bb_invoice_photo_review_batches b
 where b.reviewer_telegram_user_id=p_reviewer and b.route_id=route_row.route_id
 and b.status='collecting' and b.expires_at>now()
 for update;
 if not found then
   insert into public.bb_invoice_photo_review_batches(route_id,reviewer_telegram_user_id,status)
   values(route_row.route_id,p_reviewer,'collecting')
   returning * into existing_batch;
   created:=true;
 end if;
 -- Route row and collecting batch are locked above. Check same Telegram photo before quota.
 select q.source_message_id into retained_message from public.bb_invoice_photo_queue q
 where q.review_batch_id=existing_batch.batch_id and
 (q.telegram_file_id=p_file_id or (nullif(p_file_unique_id,'') is not null and q.file_unique_id=p_file_unique_id))
 order by q.source_message_id limit 1;
 if found then
   update public.bb_invoice_photo_review_batches set last_received_at=now() where batch_id=existing_batch.batch_id;
   return jsonb_build_object('ok',true,'duplicate',true,'duplicate_reason','same_telegram_picture','retained_message_id',retained_message,'first',false,'batch_id',existing_batch.batch_id);
 end if;
 select count(*) into total from public.bb_invoice_photo_queue where review_batch_id=existing_batch.batch_id;
 if total>=150 then
   return jsonb_build_object('ok',false,'duplicate',false,'batch_full',true,'count',total,'batch_id',existing_batch.batch_id);
 end if;
 insert into public.bb_invoice_photo_queue(route_id,source_chat_id,source_thread_id,source_message_id,telegram_file_id,file_unique_id,review_batch_id,expires_at)
 values(route_row.route_id,p_reviewer,0,p_message_id,p_file_id,p_file_unique_id,existing_batch.batch_id,existing_batch.expires_at)
 on conflict (source_chat_id,source_message_id) do nothing returning queue_id into photo_id;
 update public.bb_invoice_photo_review_batches set last_received_at=now()
 where batch_id=existing_batch.batch_id;
 return jsonb_build_object('ok',true,'duplicate',photo_id is null,'first',created,'count',total+1,'batch_id',existing_batch.batch_id);
end $function$;
commit;
