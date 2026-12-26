"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Foutmelding, Laden, Leeg, Tegel, dagLabel, euro, naarTekst, som, vanTekst } from "./onderdelen";
import Drukte from "./Drukte";
import Maanden from "./Maanden";
import Stilliggend from "./Stilliggend";

type Per = "dag" | "week" | "maand";
type Tab = "producten" | "betaalwijze" | "inkoop" | "drukte" | "maanden" | "stil";

type ProductRij = { naam: string; eenheid: "STUK" | "KILO"; hoeveelheid: number; omzet: number; bonnen: number };
type BetaalRij = {
    dag: string;
    verkooptype: "WINKEL" | "BESTELLING" | "BEDRIJF";
    betaalwijze: "PIN" | "CONTANT" | null;
    bedrag: number;
    korting: number;
    bonnen: number;
    uit_rapport: boolean;
};
type InkoopRij = { id: string; dag: string; leverancier: string | null; bedrag: number; omschrijving: string | null };

type Gegevens = { producten: ProductRij[]; betaal: BetaalRij[]; inkoop: InkoopRij[] };

const TABS: { id: Tab; label: string }[] = [
    { id: "producten", label: "Producten" },
    { id: "betaalwijze", label: "Pin / contant" },
    { id: "inkoop", label: "Leveranciers" },
    { id: "drukte", label: "Drukte" },
    { id: "maanden", label: "Per maand" },
    { id: "stil", label: "Ligt stil" },
];

const GEEN_LEVERANCIER = "Niet ingevuld";

/** Eerste en laatste dag van de dag, week (ma t/m zo) of maand waar de datum in valt. */
function periodeVan(per: Per, datum: Date): { start: Date; eind: Date } {
    const j = datum.getFullYear();
    const m = datum.getMonth();
    const d = datum.getDate();
    if (per === "dag") return { start: new Date(j, m, d), eind: new Date(j, m, d) };
    if (per === "maand") return { start: new Date(j, m, 1), eind: new Date(j, m + 1, 0) };
    const naMaandag = (datum.getDay() + 6) % 7;
    return { start: new Date(j, m, d - naMaandag), eind: new Date(j, m, d - naMaandag + 6) };
}

function verschuif(per: Per, datum: Date, stap: number): Date {
    const j = datum.getFullYear();
    const m = datum.getMonth();
    const d = datum.getDate();
    if (per === "dag") return new Date(j, m, d + stap);
    if (per === "week") return new Date(j, m, d + 7 * stap);
    return new Date(j, m + stap, 1);
}

function periodeTitel(per: Per, start: Date, eind: Date): string {
    if (per === "dag") {
        return start.toLocaleDateString("nl-NL", { weekday: "short", day: "numeric", month: "long", year: "numeric" });
    }
    if (per === "maand") return start.toLocaleDateString("nl-NL", { month: "long", year: "numeric" });
    const kort: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
    return `${start.toLocaleDateString("nl-NL", kort)} t/m ${eind.toLocaleDateString("nl-NL", { ...kort, year: "numeric" })}`;
}

export default function OverzichtPage() {
    const [tab, setTab] = useState<Tab>("producten");
    const [per, setPer] = useState<Per>("dag");
    const [datum, setDatum] = useState<Date>(new Date());
    const [gegevens, setGegevens] = useState<Gegevens | null>(null);
    const [fout, setFout] = useState<string | null>(null);
    const laatsteAanvraag = useRef(0);

    const { start, eind } = periodeVan(per, datum);
    const startTekst = naarTekst(start);
    const eindTekst = naarTekst(eind);
    // Per maand en stilliggend kijken over een vaste termijn terug.
    const heeftPeriode = tab !== "maanden" && tab !== "stil";
    const isHuidig = eindTekst >= naarTekst(new Date());

    const laad = useCallback(async () => {
        // Bij snel doorbladeren kan een oud antwoord na een nieuw binnenkomen.
        const nummer = ++laatsteAanvraag.current;
        setGegevens(null);
        setFout(null);

        const bereik = { p_start: startTekst, p_eind: eindTekst };
        const [producten, betaal, inkoop] = await Promise.all([
            supabase.rpc("overzicht_producten", bereik),
            supabase.rpc("overzicht_betaalwijze", bereik),
            supabase.rpc("overzicht_inkoop", bereik),
        ]);
        if (nummer !== laatsteAanvraag.current) return;

        const fouten = producten.error || betaal.error || inkoop.error;
        if (fouten) {
            setFout(`De cijfers konden niet worden geladen: ${fouten.message}`);
            return;
        }
        setGegevens({
            producten: (producten.data ?? []) as ProductRij[],
            betaal: (betaal.data ?? []) as BetaalRij[],
            inkoop: (inkoop.data ?? []) as InkoopRij[],
        });
    }, [startTekst, eindTekst]);

    useEffect(() => {
        laad();
    }, [laad]);

    return (
        <div className="space-y-4">
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Overzicht</h1>

            <div className="grid grid-cols-3 sm:grid-cols-6 border-b border-gray-200">
                {TABS.map((t) => (
                    <button
                        key={t.id}
                        onClick={() => setTab(t.id)}
                        aria-pressed={tab === t.id}
                        className={`min-h-[44px] text-sm font-semibold border-b-2 -mb-px transition ${
                            tab === t.id
                                ? "border-green-500 text-green-700"
                                : "border-transparent text-slate-500 hover:text-slate-900"
                        }`}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            {heeftPeriode && (
                <div className="bg-white/90 rounded-xl border border-gray-200 shadow-sm p-3 sm:p-4 space-y-3">
                    <div className="grid grid-cols-3 gap-2 sm:max-w-sm">
                        {(["dag", "week", "maand"] as Per[]).map((p) => (
                            <button
                                key={p}
                                onClick={() => setPer(p)}
                                aria-pressed={per === p}
                                className={`min-h-[44px] rounded-lg text-sm font-semibold capitalize transition ${
                                    per === p
                                        ? "bg-blue-500 text-white shadow-md"
                                        : "bg-white text-slate-700 border border-gray-300 hover:bg-gray-50"
                                }`}
                            >
                                {p}
                            </button>
                        ))}
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setDatum(verschuif(per, datum, -1))}
                            aria-label={`Vorige ${per}`}
                            className="min-h-[44px] min-w-[44px] rounded-lg border border-gray-300 bg-white text-xl text-slate-700 hover:bg-gray-50"
                        >
                            ‹
                        </button>
                        <div className="flex-1 sm:flex-none sm:min-w-[260px] text-center font-semibold text-slate-900">
                            {periodeTitel(per, start, eind)}
                        </div>
                        <button
                            onClick={() => setDatum(verschuif(per, datum, 1))}
                            disabled={isHuidig}
                            aria-label={`Volgende ${per}`}
                            className="min-h-[44px] min-w-[44px] rounded-lg border border-gray-300 bg-white text-xl text-slate-700 hover:bg-gray-50 disabled:opacity-30"
                        >
                            ›
                        </button>
                        <input
                            type="date"
                            aria-label="Kies een datum"
                            value={naarTekst(datum)}
                            max={naarTekst(new Date())}
                            onChange={(e) => e.target.value && setDatum(vanTekst(e.target.value))}
                            className="hidden sm:block ml-auto min-h-[44px] border border-gray-300 rounded-lg px-3 bg-white text-slate-900"
                        />
                    </div>
                </div>
            )}

            {tab === "maanden" ? (
                <Maanden />
            ) : tab === "stil" ? (
                <Stilliggend />
            ) : tab === "drukte" ? (
                <Drukte start={startTekst} eind={eindTekst} perWeekdag={per !== "dag"} />
            ) : fout ? (
                <Foutmelding tekst={fout} opnieuw={laad} />
            ) : !gegevens ? (
                <Laden />
            ) : tab === "producten" ? (
                <Producten rijen={gegevens.producten} korting={som(gegevens.betaal, (b) => b.korting)} />
            ) : tab === "betaalwijze" ? (
                <Betaalwijze rijen={gegevens.betaal} perDag={per !== "dag"} />
            ) : (
                <Leveranciers rijen={gegevens.inkoop} />
            )}
        </div>
    );
}

function Producten({ rijen, korting }: { rijen: ProductRij[]; korting: number }) {
    const [zoek, setZoek] = useState("");
    const [sorteer, setSorteer] = useState<"omzet" | "hoeveelheid">("omzet");

    const getoond = useMemo(() => {
        const term = zoek.toLowerCase().trim();
        return rijen
            .filter((r) => r.naam.toLowerCase().includes(term))
            .sort((a, b) => Number(b[sorteer]) - Number(a[sorteer]));
    }, [rijen, zoek, sorteer]);

    if (rijen.length === 0) return <Leeg tekst="Niets verkocht in deze periode." />;

    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
                <Tegel
                    label="Verkocht"
                    bedrag={euro(som(rijen, (r) => r.omzet))}
                    sub={korting > 0 ? `hier gaat nog ${euro(korting)} aan vouchers af` : undefined}
                />
                <Tegel label="Verschillende producten" bedrag={String(rijen.length)} />
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
                <input
                    type="search"
                    value={zoek}
                    onChange={(e) => setZoek(e.target.value)}
                    placeholder="Zoek een product…"
                    className="flex-1 min-h-[44px] border border-gray-300 rounded-lg px-3 bg-white text-base text-slate-900 placeholder:text-slate-400"
                />
                <select
                    aria-label="Sorteren"
                    value={sorteer}
                    onChange={(e) => setSorteer(e.target.value as "omzet" | "hoeveelheid")}
                    className="min-h-[44px] border border-gray-300 rounded-lg px-3 bg-white text-base text-slate-900"
                >
                    <option value="omzet">Hoogste omzet eerst</option>
                    <option value="hoeveelheid">Meest verkocht eerst</option>
                </select>
            </div>

            {getoond.length === 0 ? (
                <Leeg tekst="Geen product gevonden met die naam." />
            ) : (
                <div className="bg-white/90 rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                    <table className="w-full text-sm sm:text-base">
                        <thead className="bg-gray-50 text-slate-600 text-sm">
                            <tr>
                                <th className="px-3 sm:px-4 py-2 text-left font-semibold">Product</th>
                                <th className="px-2 py-2 text-right font-semibold">Verkocht</th>
                                <th className="px-3 sm:px-4 py-2 text-right font-semibold">Omzet</th>
                            </tr>
                        </thead>
                        <tbody>
                            {getoond.map((r) => (
                                <tr key={`${r.naam}|${r.eenheid}`} className="border-t border-gray-200 text-slate-900">
                                    <td className="px-3 sm:px-4 py-2.5">{r.naam}</td>
                                    <td className="px-2 py-2.5 text-right tabular-nums whitespace-nowrap">
                                        {Number(r.hoeveelheid).toLocaleString("nl-NL", { maximumFractionDigits: 2 })}{" "}
                                        <span className="text-slate-500">{r.eenheid === "KILO" ? "kg" : "st"}</span>
                                    </td>
                                    <td className="px-3 sm:px-4 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap">
                                        {euro(Number(r.omzet))}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

function Betaalwijze({ rijen, perDag }: { rijen: BetaalRij[]; perDag: boolean }) {
    if (rijen.length === 0) return <Leeg tekst="Geen verkopen in deze periode." />;

    const van = (lijst: BetaalRij[], wijze: BetaalRij["betaalwijze"]) => lijst.filter((r) => r.betaalwijze === wijze);
    const bonnen = (lijst: BetaalRij[]) => {
        const n = som(lijst, (r) => r.bonnen);
        return `${n} ${n === 1 ? "bon" : "bonnen"}`;
    };
    const bedrag = (lijst: BetaalRij[]) => som(lijst, (r) => r.bedrag);

    const onbekend = van(rijen, null);
    // Zonder deze controle staat er € 0,00 pin en contant, alsof er niets is betaald.
    const nietsBekend = onbekend.length === rijen.length;
    const tegel = (wijze: "PIN" | "CONTANT") =>
        nietsBekend
            ? { bedrag: "–", sub: "nog niet bijgehouden" }
            : { bedrag: euro(bedrag(van(rijen, wijze))), sub: bonnen(van(rijen, wijze)) };
    const buitenWinkel = rijen.filter((r) => r.verkooptype !== "WINKEL" && r.betaalwijze !== null);
    const dagen = [...new Set(rijen.map((r) => r.dag))].sort().reverse();
    const uitRapport = rijen.some((r) => r.uit_rapport);
    const onderNul = rijen.some((r) => r.uit_rapport && Number(r.bedrag) < 0);

    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <Tegel label="💳 Pin" {...tegel("PIN")} kleur="text-blue-600" />
                <Tegel label="💵 Contant" {...tegel("CONTANT")} kleur="text-green-600" />
                <div className="col-span-2 sm:col-span-1">
                    <Tegel label="Totaal" bedrag={euro(bedrag(rijen))} sub={bonnen(rijen)} />
                </div>
            </div>

            {buitenWinkel.length > 0 && (
                <p className="text-sm text-slate-600">
                    Hierin zit {euro(bedrag(van(buitenWinkel, "PIN")))} pin en {euro(bedrag(van(buitenWinkel, "CONTANT")))}{" "}
                    contant van bestellingen en bedrijfsverkopen.
                </p>
            )}

            {uitRapport && (
                <p className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-slate-700">
                    Tot en met 23 december 2026 komt pin uit het rapport van het pinapparaat. Contant is wat er dan van
                    de winkelomzet overblijft.
                    {onderNul && " Staat contant onder nul, dan is er die dag meer gepind dan er in de kassa is aangeslagen."}
                </p>
            )}

            {onbekend.length > 0 && (
                <p className="rounded-xl border border-orange-300 bg-orange-50 p-3 text-sm text-slate-700">
                    Van {bonnen(onbekend)} ({euro(bedrag(onbekend))}) is niet vastgelegd of het pin of contant was. De
                    kassa bewaart dit pas sinds 25 december 2026; bij elke nieuwe verkoop komt het hier vanzelf te staan.
                </p>
            )}

            {perDag && (
                <div className="bg-white/90 rounded-xl border border-gray-200 shadow-sm overflow-x-auto">
                    <table className="w-full text-sm sm:text-base">
                        <thead className="bg-gray-50 text-slate-600 text-sm">
                            <tr>
                                <th className="px-3 sm:px-4 py-2 text-left font-semibold">Dag</th>
                                <th className="px-2 py-2 text-right font-semibold">Pin</th>
                                <th className="px-2 py-2 text-right font-semibold">Contant</th>
                                <th className="px-3 sm:px-4 py-2 text-right font-semibold">Totaal</th>
                            </tr>
                        </thead>
                        <tbody>
                            {dagen.map((dag) => {
                                const vanDag = rijen.filter((r) => r.dag === dag);
                                const heeftKeuze = vanDag.some((r) => r.betaalwijze !== null);
                                return (
                                    <tr key={dag} className="border-t border-gray-200 text-slate-900 tabular-nums">
                                        <td className="px-3 sm:px-4 py-2.5 whitespace-nowrap">{dagLabel(dag)}</td>
                                        <td className="px-2 py-2.5 text-right whitespace-nowrap">
                                            {heeftKeuze ? euro(bedrag(van(vanDag, "PIN"))) : "–"}
                                        </td>
                                        <td className="px-2 py-2.5 text-right whitespace-nowrap">
                                            {heeftKeuze ? euro(bedrag(van(vanDag, "CONTANT"))) : "–"}
                                        </td>
                                        <td className="px-3 sm:px-4 py-2.5 text-right font-semibold whitespace-nowrap">
                                            {euro(bedrag(vanDag))}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

function Leveranciers({ rijen }: { rijen: InkoopRij[] }) {
    const [open, setOpen] = useState<string | null>(null);

    const groepen = useMemo(() => {
        const perNaam = new Map<string, InkoopRij[]>();
        for (const r of rijen) {
            const naam = r.leverancier ?? GEEN_LEVERANCIER;
            perNaam.set(naam, [...(perNaam.get(naam) ?? []), r]);
        }
        return [...perNaam]
            .map(([naam, bonnen]) => ({ naam, bonnen, totaal: som(bonnen, (b) => b.bedrag) }))
            .sort((a, b) => b.totaal - a.totaal);
    }, [rijen]);

    if (rijen.length === 0) return <Leeg tekst="Geen inkoop in deze periode." />;

    const totaal = som(rijen, (r) => r.bedrag);

    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
                <Tegel label="Totaal ingekocht" bedrag={euro(totaal)} kleur="text-red-700" />
                <Tegel label="Pakbonnen" bedrag={String(rijen.length)} />
            </div>

            <div className="bg-white/90 rounded-xl border border-gray-200 shadow-sm divide-y divide-gray-200 overflow-hidden">
                {groepen.map((g) => {
                    const isOpen = open === g.naam;
                    const aandeel = totaal > 0 ? Math.round((g.totaal / totaal) * 100) : 0;
                    return (
                        <div key={g.naam}>
                            <button
                                onClick={() => setOpen(isOpen ? null : g.naam)}
                                aria-expanded={isOpen}
                                className="w-full min-h-[44px] px-3 sm:px-4 py-3 text-left hover:bg-gray-50 transition"
                            >
                                <span className="flex items-baseline justify-between gap-3">
                                    <span className={`font-semibold ${g.naam === GEEN_LEVERANCIER ? "text-slate-500" : "text-slate-900"}`}>
                                        {isOpen ? "▾" : "▸"} {g.naam}
                                    </span>
                                    <span className="font-bold tabular-nums text-slate-900 whitespace-nowrap">{euro(g.totaal)}</span>
                                </span>
                                <span className="mt-1.5 flex items-center gap-3 text-sm text-slate-500">
                                    <span className="h-1.5 flex-1 rounded-full bg-gray-100">
                                        <span className="block h-full rounded-full bg-red-400" style={{ width: `${aandeel}%` }} />
                                    </span>
                                    <span className="tabular-nums whitespace-nowrap">
                                        {aandeel}% · {g.bonnen.length} {g.bonnen.length === 1 ? "pakbon" : "pakbonnen"}
                                    </span>
                                </span>
                            </button>
                            {isOpen && (
                                <ul className="bg-gray-50 px-3 sm:px-4 py-2 text-sm text-slate-700">
                                    {g.bonnen.map((b) => (
                                        <li key={b.id} className="flex justify-between gap-3 py-1.5">
                                            <span>
                                                {dagLabel(b.dag)}
                                                {b.omschrijving && <span className="text-slate-500"> · {b.omschrijving}</span>}
                                            </span>
                                            <span className="tabular-nums">{euro(Number(b.bedrag))}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
