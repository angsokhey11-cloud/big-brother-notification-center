alter table public.bb_serey_users add column document_ref jsonb;
alter table public.bb_serey_users add constraint bb_serey_document_ref_shape check (document_ref is null or (jsonb_typeof(document_ref)='object' and document_ref ? 'file_id' and document_ref ? 'received_at' and char_length(document_ref->>'file_id') between 1 and 512 and octet_length(document_ref::text)<=2048));
-- An opaque Telegram file reference only, never image bytes or extracted invoice details.
-- The edge checks expiry and identity before every reuse. Revocation clears references.
create function public.bb_serey_clear_document_on_access_change() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.status is distinct from old.status or new.user_id is distinct from old.user_id or new.image_enabled is distinct from old.image_enabled then new.document_ref:=null;end if;
 return new;
end $$;
revoke all on function public.bb_serey_clear_document_on_access_change() from public,anon,authenticated;
create trigger bb_serey_clear_document_on_access_change before update of status,user_id,image_enabled on public.bb_serey_users for each row execute function public.bb_serey_clear_document_on_access_change();
