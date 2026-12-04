alter table public.bb_serey_users add column voice_enabled boolean not null default false;
update public.bb_serey_users set voice_enabled=true where owner=true and status='active';
alter table public.bb_serey_usage add column input_kind text not null default 'text' check(input_kind in ('text','voice')), add column audio_tokens integer not null default 0 check(audio_tokens>=0), add column audio_seconds integer not null default 0 check(audio_seconds between 0 and 60);
