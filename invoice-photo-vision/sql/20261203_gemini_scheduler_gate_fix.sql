do $fix$
declare j record; updated_command text;
begin
 select jobid,command into strict j from cron.job where jobname='bb_invoice_photo_idle_review';
 if position('ai_processing' in j.command)=0 then
  if position('b.status=''awaiting_review'' and b.review_notice_sent_at is null' in j.command)=0 then raise exception 'Unexpected scheduler condition'; end if;
  updated_command:=replace(j.command,'b.status=''awaiting_review'' and b.review_notice_sent_at is null','((b.status=''awaiting_review'' and b.review_notice_sent_at is null) or b.status=''ai_processing'')');
  updated_command:=replace(updated_command,'timeout_milliseconds := 15000','timeout_milliseconds := 90000');
  perform cron.alter_job(j.jobid,command=>updated_command);
 end if;
 perform public.bb_bot_refresh_cron_v1('bb_invoice_photo_idle_review');
end $fix$;