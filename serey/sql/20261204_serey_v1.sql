-- Serey V1: isolated, default-deny Telegram access. No accounting tools.
create table public.bb_serey_users (
 telegram_user_id text primary key check (telegram_user_id ~ '^[0-9]{5,20}$'),
 display_name text not null default '', username text not null default '',
 status text not null default 'pending' check(status in ('pending','verified','active','suspended','rejected')),
 user_id uuid unique references auth.users(id) on delete set null,
 owner boolean not null default false,
 verified_by uuid references auth.users(id) on delete set null,
 verified_at timestamptz, updated_at timestamptz not null default now(),
 context jsonb not null default '[]', context_at timestamptz,
 created_at timestamptz not null default now(),
 check(not owner or user_id is not null)
);
create unique index bb_serey_one_owner on public.bb_serey_users(owner) where owner;
create table public.bb_serey_usage (
 update_id bigint primary key, telegram_user_id text not null,
 created_at timestamptz not null default now(), state text not null default 'reserved',
 input_tokens integer not null default 0, output_tokens integer not null default 0,
 thinking_tokens integer not null default 0, cost_usd numeric(12,8) not null default 0.02
);
create index bb_serey_usage_created on public.bb_serey_usage(created_at);
create index bb_serey_usage_user on public.bb_serey_usage(telegram_user_id,created_at);
create table public.bb_serey_updates (update_id bigint primary key, created_at timestamptz not null default now());
create table public.bb_serey_audit (
 id bigint generated always as identity primary key, actor uuid references auth.users(id) on delete set null,
 telegram_user_id text, action text not null, created_at timestamptz not null default now()
);
create table public.bb_serey_settings (
 id integer primary key check(id=1), enabled boolean not null default true,
 monthly_budget numeric(10,2) not null default 5 check(monthly_budget between 0 and 100),
 updated_at timestamptz not null default now()
);
insert into public.bb_serey_settings(id) values(1);
alter table public.bb_serey_users enable row level security;
alter table public.bb_serey_usage enable row level security;
alter table public.bb_serey_updates enable row level security;
alter table public.bb_serey_audit enable row level security;
alter table public.bb_serey_settings enable row level security;
revoke all on public.bb_serey_users,public.bb_serey_usage,public.bb_serey_updates,public.bb_serey_audit,public.bb_serey_settings from public,anon,authenticated;
grant select,insert,update,delete on public.bb_serey_users,public.bb_serey_usage,public.bb_serey_updates,public.bb_serey_audit,public.bb_serey_settings to service_role;
grant usage,select on sequence public.bb_serey_audit_id_seq to service_role;
create function public.bb_serey_reserve(p_update bigint,p_telegram text) returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare cfg public.bb_serey_settings%rowtype; used numeric;
begin
 select * into cfg from public.bb_serey_settings where id=1 for update;
 if not cfg.enabled then return 'disabled'; end if;
 if not exists(select 1 from public.bb_serey_users where telegram_user_id=p_telegram and status='active') then return 'denied'; end if;
 if exists(select 1 from public.bb_serey_usage where update_id=p_update) then return 'duplicate'; end if;
 if (select count(*) from public.bb_serey_usage where telegram_user_id=p_telegram and created_at>now()-interval '1 minute')>=5 then return 'rate'; end if;
 if exists(select 1 from public.bb_serey_usage where telegram_user_id=p_telegram and state='reserved' and created_at>now()-interval '90 seconds') then return 'busy'; end if;
 select coalesce(sum(cost_usd),0) into used from public.bb_serey_usage where created_at>=date_trunc('month',now() at time zone 'Asia/Phnom_Penh') at time zone 'Asia/Phnom_Penh';
 if used+0.02>cfg.monthly_budget then return 'budget'; end if;
 insert into public.bb_serey_usage(update_id,telegram_user_id) values(p_update,p_telegram); return 'ok';
end $$;
revoke all on function public.bb_serey_reserve(bigint,text) from public,anon,authenticated;
grant execute on function public.bb_serey_reserve(bigint,text) to service_role;
