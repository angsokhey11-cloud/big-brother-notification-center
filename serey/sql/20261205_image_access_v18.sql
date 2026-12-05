alter table public.bb_serey_users add column image_enabled boolean not null default false;
alter table public.bb_serey_usage drop constraint bb_serey_usage_input_kind_check, add constraint bb_serey_usage_input_kind_check check(input_kind in ('text','voice','image'));
-- No automatic disclosure of invoice images to an external model. Admin must opt in.
