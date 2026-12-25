-- Overzichten: verkochte producten, pin/contant en inkoop per leverancier.

-- ── Betaalwijze en voucherkorting op de bon ──────────────────────────────────
-- De kassa vroeg al om pin of contant, maar bewaarde het antwoord niet. Bonnen
-- van voor deze wijziging houden daarom betaalwijze null ("niet vastgelegd").
alter table public.receipts
    add column if not exists betaalwijze text
        check (betaalwijze in ('PIN', 'CONTANT')),
    add column if not exists korting numeric(12, 2) not null default 0
        check (korting >= 0);

-- Het bontotaal wordt door triggers uit de regels herberekend; zonder de korting
-- hier mee te nemen zou de voucher van 5 euro alsnog als omzet tellen.
create or replace function public.recalc_receipt_total()
    returns trigger
    language plpgsql
as $$
begin
    update receipts r
       set total_gross = greatest(0, coalesce((
           select sum(line_total) from receipt_items ri where ri.receipt_id = r.id
       ), 0) - r.korting)
     where r.id = coalesce(new.receipt_id, old.receipt_id);
    return null;
end $$;

create or replace function public.update_receipt_total()
    returns trigger
    language plpgsql
as $$
begin
    update public.receipts r
       set total_gross = greatest(0, coalesce((
           select sum(ri.line_total) from public.receipt_items ri where ri.receipt_id = r.id
       ), 0) - r.korting)
     where r.id = coalesce(new.receipt_id, old.receipt_id);
    return coalesce(new, old);
end $$;

-- Eerst weg en dan opnieuw: een tweede versie ernaast maakt aanroepen met de oude
-- vier argumenten dubbelzinnig. Een tablet waar de oude kassa nog openstaat blijft
-- werken doordat de nieuwe argumenten een standaardwaarde hebben.
drop function if exists public.checkout_create(jsonb, text, timestamptz, text);

create function public.checkout_create(
    _items       jsonb,
    _note        text default null,
    _paid_at     timestamptz default null,
    _sale_type   text default 'WINKEL',
    _betaalwijze text default null,
    _korting     numeric default 0
)
    returns uuid
    language plpgsql
    security definer
    set search_path = public
as $$
declare
    _receipt_id uuid;
    _item       jsonb;
    _subtotaal  numeric := 0;
    _product_id uuid;
    _quantity   numeric;
    _weight_kg  numeric;
    _unit       unit_type;
    _aftrek     numeric;
begin
    select coalesce(sum((i ->> 'line_total')::numeric), 0)
      into _subtotaal
      from jsonb_array_elements(_items) i;

    _aftrek := least(greatest(coalesce(_korting, 0), 0), _subtotaal);

    insert into receipts (total_gross, note, paid_at, sale_type, created_at, betaalwijze, korting)
    values (_subtotaal - _aftrek, _note, coalesce(_paid_at, now()), _sale_type, now(), _betaalwijze, _aftrek)
    returning id into _receipt_id;

    for _item in select * from jsonb_array_elements(_items)
    loop
        _product_id := (_item ->> 'product_id')::uuid;
        _unit       := (_item ->> 'unit')::unit_type;
        _quantity   := (_item ->> 'quantity')::numeric;
        _weight_kg  := (_item ->> 'weight_kg')::numeric;

        insert into receipt_items (receipt_id, product_id, unit, quantity, weight_kg, unit_price, line_total)
        values (
            _receipt_id, _product_id, _unit, _quantity, _weight_kg,
            (_item ->> 'unit_price')::numeric,
            (_item ->> 'line_total')::numeric
        );

        if _unit = 'STUK' and _quantity is not null then
            update products set stock_quantity = greatest(0, stock_quantity - _quantity) where id = _product_id;
        elsif _unit = 'KILO' and _weight_kg is not null then
            update products set stock_quantity = greatest(0, stock_quantity - _weight_kg) where id = _product_id;
        end if;
    end loop;

    return _receipt_id;
end $$;

revoke all on function public.checkout_create(jsonb, text, timestamptz, text, text, numeric) from public;
grant execute on function public.checkout_create(jsonb, text, timestamptz, text, text, numeric)
    to anon, authenticated, service_role;

-- ── Leveranciers: verschillende schrijfwijzen samenvoegen ────────────────────
-- De pakbonnen zelf blijven zoals ze zijn ingevoerd; alleen het overzicht vertaalt.
create table if not exists public.leverancier_aliassen (
    schrijfwijze text primary key, -- kleine letters, enkele spaties
    leverancier  text not null
);

alter table public.leverancier_aliassen enable row level security;
drop policy if exists leverancier_aliassen_lezen on public.leverancier_aliassen;
create policy leverancier_aliassen_lezen on public.leverancier_aliassen
    for select to anon, authenticated using (true);
grant select on public.leverancier_aliassen to anon, authenticated;

insert into public.leverancier_aliassen (schrijfwijze, leverancier) values
    ('fresh food', 'Fresh Food'),
    ('fresh foid', 'Fresh Food'),
    ('fresh good', 'Fresh Food'),
    ('freshvfood', 'Fresh Food'),
    ('fresh food (school)', 'Fresh Food'),
    ('fresh food ( school)', 'Fresh Food'),
    ('fresh food - school', 'Fresh Food'),
    ('fresh food den haag', 'Fresh Food'),
    ('fresh food plus fust', 'Fresh Food'),
    ('fresh food (€669 fust bedrag)', 'Fresh Food'),
    ('cor', 'Cor'),
    ('vor', 'Cor'),
    ('dadels en wat bij cor', 'Cor'),
    ('heemskerk', 'Heemskerk'),
    ('heemskerd', 'Heemskerk'),
    ('rovers', 'Rovers'),
    ('rovetd', 'Rovers'),
    ('de mooij', 'De Mooij'),
    ('de mmoij', 'De Mooij'),
    ('de mooij 6/7 juli', 'De Mooij'),
    ('w de mooij', 'De Mooij'),
    ('w de mooi', 'De Mooij'),
    ('eieren', 'Eieren'),
    ('eieren 🥚', 'Eieren'),
    ('eiren', 'Eieren'),
    ('eieten', 'Eieren')
on conflict (schrijfwijze) do nothing;

create or replace function public.leverancier_naam(p_naam text)
    returns text
    language sql
    stable
    set search_path = public
as $$
    select coalesce(
        (select a.leverancier from leverancier_aliassen a
          where a.schrijfwijze = lower(regexp_replace(trim(p_naam), '\s+', ' ', 'g'))),
        nullif(regexp_replace(trim(p_naam), '\s+', ' ', 'g'), '')
    );
$$;

-- ── Overzichten ──────────────────────────────────────────────────────────────
-- Een bon krijgt now() als tijdstip, dus de dag is de Nederlandse dag.
create or replace function public.overzicht_producten(p_start date, p_eind date)
    returns table (naam text, eenheid text, hoeveelheid numeric, omzet numeric, bonnen bigint)
    language sql
    stable
    set search_path = public
as $$
    select trim(p.name),
           ri.unit::text,
           sum(case when ri.unit = 'KILO' then ri.weight_kg else ri.quantity end),
           sum(ri.line_total),
           count(distinct ri.receipt_id)
      from receipts r
      join receipt_items ri on ri.receipt_id = r.id
      join products p on p.id = ri.product_id
     where r.created_at >= p_start::timestamp at time zone 'Europe/Amsterdam'
       and r.created_at < (p_eind + 1)::timestamp at time zone 'Europe/Amsterdam'
     group by 1, 2
     order by 4 desc, 1;
$$;

create or replace function public.overzicht_betaalwijze(p_start date, p_eind date)
    returns table (dag date, verkooptype text, betaalwijze text, bedrag numeric, korting numeric, bonnen bigint)
    language sql
    stable
    set search_path = public
as $$
    select (r.created_at at time zone 'Europe/Amsterdam')::date,
           r.sale_type,
           r.betaalwijze,
           sum(r.total_gross),
           sum(r.korting),
           count(*)
      from receipts r
     where r.created_at >= p_start::timestamp at time zone 'Europe/Amsterdam'
       and r.created_at < (p_eind + 1)::timestamp at time zone 'Europe/Amsterdam'
     group by 1, 2, 3
     order by 1, 2, 3;
$$;

-- Het inkoopscherm slaat de gekozen dag op alsof die UTC is. Hier dus bewust geen
-- omrekening naar Nederlandse tijd, anders schuift een late pakbon een dag op.
create or replace function public.overzicht_inkoop(p_start date, p_eind date)
    returns table (id uuid, dag date, leverancier text, bedrag numeric, omschrijving text)
    language sql
    stable
    set search_path = public
as $$
    select o.id,
           (o.created_at at time zone 'UTC')::date,
           leverancier_naam(o.supplier),
           coalesce(o.total_amount, 0),
           o.note
      from purchase_orders o
     where o.created_at >= p_start::timestamp at time zone 'UTC'
       and o.created_at < (p_eind + 1)::timestamp at time zone 'UTC'
     order by o.created_at desc;
$$;

-- Vaste leveranciers voor de knoppen in het inkoopscherm, meest gebruikt eerst.
create or replace function public.leveranciers_lijst()
    returns table (leverancier text, pakbonnen bigint)
    language sql
    stable
    set search_path = public
as $$
    select leverancier_naam(o.supplier), count(*)
      from purchase_orders o
     where leverancier_naam(o.supplier) is not null
     group by 1
    having count(*) >= 3
     order by 2 desc, 1;
$$;

-- Omzet en inkoop naast elkaar, nieuwste maand eerst.
create or replace function public.overzicht_maanden(p_maanden int default 12)
    returns table (maand date, omzet numeric, inkoop numeric, bonnen bigint)
    language sql
    stable
    set search_path = public
as $$
    with verkoop as (
        select date_trunc('month', created_at at time zone 'Europe/Amsterdam')::date m,
               sum(total_gross) bedrag, count(*) n
          from receipts group by 1
    ), inkopen as (
        select date_trunc('month', created_at at time zone 'UTC')::date m, sum(total_amount) bedrag
          from purchase_orders group by 1
    )
    select coalesce(v.m, i.m), coalesce(v.bedrag, 0), coalesce(i.bedrag, 0), coalesce(v.n, 0)
      from verkoop v
      full join inkopen i on i.m = v.m
     where coalesce(v.m, i.m) > date_trunc('month', now() at time zone 'Europe/Amsterdam')::date
                                - make_interval(months => p_maanden)
     order by 1 desc;
$$;

-- Alleen winkelverkoop: bedrijfsverkopen worden vaak 's avonds achteraf ingevoerd
-- en zeggen dus niets over de drukte in de winkel. "dagen" is het aantal keren dat
-- de winkel op die weekdag open was, om een gemiddelde te kunnen rekenen.
create or replace function public.overzicht_drukte(p_start date, p_eind date)
    returns table (weekdag int, uur int, bonnen bigint, omzet numeric, dagen bigint)
    language sql
    stable
    set search_path = public
as $$
    with winkel as (
        select r.created_at at time zone 'Europe/Amsterdam' as moment, r.total_gross
          from receipts r
         where r.sale_type = 'WINKEL'
           and r.created_at >= p_start::timestamp at time zone 'Europe/Amsterdam'
           and r.created_at < (p_eind + 1)::timestamp at time zone 'Europe/Amsterdam'
    ), open_dagen as (
        select extract(isodow from moment)::int as wd, count(distinct moment::date) as n
          from winkel group by 1
    )
    select extract(isodow from w.moment)::int, extract(hour from w.moment)::int,
           count(*), sum(w.total_gross), max(o.n)
      from winkel w
      join open_dagen o on o.wd = extract(isodow from w.moment)::int
     group by 1, 2
     order by 1, 2;
$$;

-- Producten die nog in de kassa staan maar niet meer verkocht worden. Een product
-- dat zelf pas kort bestaat heeft nog geen kans gehad en telt niet mee.
create or replace function public.overzicht_stil(p_dagen int default 60)
    returns table (id uuid, naam text, eenheid text, laatst_verkocht date)
    language sql
    stable
    set search_path = public
as $$
    select p.id, trim(p.name), p.unit::text,
           (max(r.created_at) at time zone 'Europe/Amsterdam')::date
      from products p
      left join receipt_items ri on ri.product_id = p.id
      left join receipts r on r.id = ri.receipt_id
     where p.is_active
       and p.created_at < now() - make_interval(days => p_dagen)
     group by p.id, p.name, p.unit
    having coalesce(max(r.created_at), '-infinity') < now() - make_interval(days => p_dagen)
     order by 4 nulls first, 2;
$$;

notify pgrst, 'reload schema';
