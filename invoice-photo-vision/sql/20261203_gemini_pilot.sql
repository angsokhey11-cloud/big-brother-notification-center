begin;
alter table public.bb_invoice_photo_routes add column vision_mode text not null default 'manual' check (vision_mode in ('manual','pilot'));
alter table public.bb_invoice_photo_queue add column vision_started_at timestamptz, add column vision_result jsonb;
alter table public.bb_invoice_photo_queue drop constraint bb_invoice_photo_queue_review_state_chk;
alter table public.bb_invoice_photo_queue add constraint bb_invoice_photo_queue_review_state_chk check (review_state in ('pending_review','confirmed','ai_proposed'));
alter table public.bb_invoice_photo_review_batches drop constraint bb_invoice_photo_review_batches_status_check;
alter table public.bb_invoice_photo_review_batches add constraint bb_invoice_photo_review_batches_status_check check(status in ('collecting','awaiting_review','approved','delivering','completed','expired','failed','ai_processing'));
CREATE OR REPLACE FUNCTION public.bb_invoice_photo_close(p_reviewer text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare route_row record; b record; total integer;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
 select * into route_row from public.bb_invoice_photo_routes
 where active=true and reviewer_telegram_user_id=p_reviewer and source_chat_id=p_reviewer
 and source_thread_id=0 and intake_mode='private_forward_only' and review_mode='manual_all' for update;
 if not found then raise exception 'Private review not enabled'; end if;
 select * into b from public.bb_invoice_photo_review_batches
 where route_id=route_row.route_id and reviewer_telegram_user_id=p_reviewer
 and status='collecting' and expires_at>now() order by created_at desc limit 1 for update;
 if not found then return jsonb_build_object('ok',false,'reason','No photos pending. Forward pictures privately first.'); end if;
 select count(*) into total from public.bb_invoice_photo_queue where review_batch_id=b.batch_id;
 if total=0 then return jsonb_build_object('ok',false,'reason','Empty batch'); end if;
 update public.bb_invoice_photo_review_batches set status=case when route_row.vision_mode='pilot' then 'ai_processing' else 'awaiting_review' end,review_requested_at=now() where batch_id=b.batch_id;
 return jsonb_build_object('ok',true,'batch_id',b.batch_id,'count',total,'vision_mode',route_row.vision_mode);
end $function$;
CREATE OR REPLACE FUNCTION public.bb_invoice_photo_auto_close()
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare rec record;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Server only'; end if;
 for rec in
  select b.batch_id,r.vision_mode from public.bb_invoice_photo_review_batches b
  join public.bb_invoice_photo_routes r on r.route_id=b.route_id
  where b.status='collecting' and b.expires_at>now() and r.active=true
    and b.last_received_at < now()-(r.idle_seconds*interval '1 second')
  for update of b skip locked
 loop
   if exists(select 1 from public.bb_invoice_photo_queue where review_batch_id=rec.batch_id) then
     update public.bb_invoice_photo_review_batches set status=case when rec.vision_mode='pilot' then 'ai_processing' else 'awaiting_review' end,review_requested_at=now() where batch_id=rec.batch_id;
     return next rec.batch_id;
   end if;
 end loop;
end $function$;
CREATE OR REPLACE FUNCTION public.bb_bot_refresh_cron_v1(p_job_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE v_needed boolean := false; v_job_id bigint; v_active boolean;
BEGIN
  IF p_job_name = 'bb_bank_assistant_queue_recovery_v52' THEN
    SELECT EXISTS(SELECT 1 FROM public.bb_bank_assistant_queue WHERE attempts < 3) INTO v_needed;
  ELSIF p_job_name = 'bb_staff_assistant_status_delivery' THEN
    SELECT EXISTS(SELECT 1 FROM public.bb_staff_assistant_notification_events WHERE sent_at IS NULL AND attempts < 5) INTO v_needed;
  ELSIF p_job_name = 'bb_invoice_photo_idle_review' THEN
    SELECT
      EXISTS (
        SELECT 1 FROM public.bb_invoice_photo_review_batches b
        JOIN public.bb_invoice_photo_routes r ON r.route_id = b.route_id
        WHERE b.status='collecting' AND b.expires_at>now() AND r.active
          AND EXISTS (SELECT 1 FROM public.bb_invoice_photo_queue q WHERE q.review_batch_id=b.batch_id)
      ) OR EXISTS (
        SELECT 1 FROM public.bb_invoice_photo_review_batches b
        WHERE ((b.status='awaiting_review' AND b.review_notice_sent_at IS NULL) OR b.status='ai_processing') AND b.expires_at>now()
      )
    INTO v_needed;
  ELSE
    RETURN;
  END IF;
  BEGIN
    SELECT jobid,active INTO v_job_id,v_active FROM cron.job WHERE jobname=p_job_name LIMIT 1;
    IF v_job_id IS NOT NULL AND v_active IS DISTINCT FROM v_needed THEN
      PERFORM cron.alter_job(v_job_id, active => v_needed);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bb_bot_refresh_cron_v1: unable to update cron job %, SQLSTATE %', p_job_name, SQLSTATE;
  END;
END
$function$;
CREATE OR REPLACE FUNCTION public.bb_invoice_photo_batch_approval_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare photo_count bigint;
declare unconfirmed bigint;
begin
  if NEW.status in ('approved','delivering','completed') then
    select count(*),
      count(*) filter(where invoice_no is null or invoice_date is null or NOT (
          (review_state='confirmed' and confirmed_by_telegram_user_id is not distinct from NEW.reviewer_telegram_user_id)
          or (review_state='ai_proposed' and confirmed_by_telegram_user_id is null and confirmed_at is null
            and coalesce(vision_result->>'provider','')='gemini' and coalesce(vision_result#>>'{proposal,needs_review}','true')='false'
            and invoice_no IS NOT DISTINCT FROM vision_result#>>'{proposal,invoice_no}' and invoice_date::text IS NOT DISTINCT FROM vision_result#>>'{proposal,invoice_date}')
        ))
      into photo_count,unconfirmed
      from public.bb_invoice_photo_queue
      where review_batch_id=NEW.batch_id;

    if photo_count=0 or unconfirmed > 0
      or NEW.approved_by_telegram_user_id is distinct from NEW.reviewer_telegram_user_id
      or NEW.approved_at is null then
      raise exception 'Batch cannot be approved or delivered until all photos have valid human or AI-proposed details and the assigned private reviewer explicitly approves it';
    end if;
  end if;
  return NEW;
end $function$;
CREATE OR REPLACE FUNCTION public.bb_invoice_photo_queue_review_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare expected_reviewer text;
declare expected_route bigint;
begin
  if NEW.review_state='ai_proposed' then
    if NEW.review_batch_id is null or NEW.invoice_no is null or NEW.invoice_no !~ '^[0-9]{1,16}$'
      or NEW.invoice_date is null or NEW.confirmed_by_telegram_user_id is not null or NEW.confirmed_at is not null
      or NEW.vision_started_at is null
      or coalesce(NEW.vision_result->>'provider','')<>'gemini'
      or coalesce(NEW.vision_result#>>'{proposal,needs_review}','true')<>'false'
      or NEW.invoice_no is distinct from NEW.vision_result#>>'{proposal,invoice_no}'
      or NEW.invoice_date::text is distinct from NEW.vision_result#>>'{proposal,invoice_date}' then
      raise exception 'AI proposal provenance or metadata invalid';
    end if;
    if NOT EXISTS(select 1 from public.bb_invoice_photo_review_batches b where b.batch_id=NEW.review_batch_id and b.route_id=NEW.route_id and b.status='ai_processing') then
      raise exception 'AI proposals may only be saved during AI processing';
    end if;
  end if;
  if NEW.review_state = 'confirmed' then
    if NEW.review_batch_id is null
      or NEW.invoice_no is null
      or NEW.invoice_no !~ '^[0-9]{1,16}$'
      or NEW.invoice_date is null
      or NEW.confirmed_at is null then
      raise exception 'Every confirmed invoice must have a review batch, exact numeric number, date, and confirmation timestamp';
    end if;
    select reviewer_telegram_user_id,route_id into expected_reviewer,expected_route
      from public.bb_invoice_photo_review_batches where batch_id=NEW.review_batch_id;
    if expected_reviewer is null or NEW.confirmed_by_telegram_user_id is distinct from expected_reviewer
       or NEW.route_id is distinct from expected_route then
      raise exception 'Invoice details must be confirmed by the mapped private reviewer for the same source';
    end if;
  end if;
  return NEW;
end $function$;
commit;