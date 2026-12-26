-- Tot 25 december 2026 bewaarde de kassa niet of een bon pin of contant was. Voor
-- die dagen komt pin uit het rapport van het pinapparaat; contant is de rest van
-- de winkelomzet. De cijfers zelf staan alleen in de database, niet in deze code.
create table if not exists public.pin_dagtotalen (
    dag    date primary key,
    bedrag numeric(12, 2) not null, -- alleen winkelverkoop
    aantal int not null
);

alter table public.pin_dagtotalen enable row level security;
drop policy if exists pin_dagtotalen_lezen on public.pin_dagtotalen;
create policy pin_dagtotalen_lezen on public.pin_dagtotalen
    for select to anon, authenticated using (true);
revoke all on public.pin_dagtotalen from anon, authenticated;
grant select on public.pin_dagtotalen to anon, authenticated;

-- Welke bonnen achteraf op PIN zijn gezet, zodat dat terug te draaien is.
create table if not exists public.pin_koppelingen (
    receipt_id    uuid primary key references public.receipts (id) on delete cascade,
    transactie_id text not null unique,
    bedrag        numeric(12, 2) not null
);

alter table public.pin_koppelingen enable row level security;
revoke all on public.pin_koppelingen from anon, authenticated;

drop function if exists public.overzicht_betaalwijze(date, date);

create function public.overzicht_betaalwijze(p_start date, p_eind date)
    returns table (
        dag date, verkooptype text, betaalwijze text, bedrag numeric, korting numeric, bonnen bigint, uit_rapport boolean
    )
    language sql
    stable
    set search_path = public
as $$
    with verkoop as (
        select (r.created_at at time zone 'Europe/Amsterdam')::date as dag,
               r.sale_type::text as verkooptype,
               r.betaalwijze,
               sum(r.total_gross) as bedrag,
               sum(r.korting) as korting,
               count(*) as bonnen
          from receipts r
         where r.created_at >= p_start::timestamp at time zone 'Europe/Amsterdam'
           and r.created_at < (p_eind + 1)::timestamp at time zone 'Europe/Amsterdam'
         group by 1, 2, 3
    ),
    rapport as (
        select p.dag, p.bedrag as pin, p.aantal,
               coalesce(sum(v.bedrag), 0) as omzet,
               coalesce(sum(v.korting), 0) as korting,
               coalesce(sum(v.bonnen), 0) as bonnen
          from pin_dagtotalen p
          left join verkoop v on v.dag = p.dag and v.verkooptype = 'WINKEL'
         where p.dag between p_start and p_eind
         group by p.dag, p.bedrag, p.aantal
    )
    select v.dag, v.verkooptype, v.betaalwijze, v.bedrag, v.korting, v.bonnen, false
      from verkoop v
     where v.verkooptype <> 'WINKEL'
        or not exists (select 1 from rapport r where r.dag = v.dag)
    union all
    select r.dag, 'WINKEL', 'PIN', r.pin, 0, r.aantal::bigint, true from rapport r
    union all
    -- Kan onder nul uitkomen als er meer is gepind dan aangeslagen.
    select r.dag, 'WINKEL', 'CONTANT', r.omzet - r.pin, r.korting, greatest(0, r.bonnen - r.aantal)::bigint, true
      from rapport r
     order by 1, 2, 3;
$$;

grant execute on function public.overzicht_betaalwijze(date, date) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
