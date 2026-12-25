"use client";

import { useState } from "react";
import { Foutmelding, Laden, Leeg, euro, som, useOverzicht } from "./onderdelen";

type DrukteRij = { weekdag: number; uur: number; bonnen: number; omzet: number; dagen: number };
type Balk = { sleutel: number; label: string; bonnen: number; omzet: number };

const WEEKDAGEN = ["", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"];

// Een enkele bon buiten openingstijd zou de grafiek anders met lege uren vullen.
const MINIMAAL_AANDEEL = 0.01;

export default function Drukte({ start, eind, perWeekdag }: { start: string; eind: string; perWeekdag: boolean }) {
    const { rijen, fout, laad } = useOverzicht<DrukteRij>("overzicht_drukte", { p_start: start, p_eind: eind });
    const [gekozen, setGekozen] = useState<number | null>(null);

    if (fout) return <Foutmelding tekst={fout} opnieuw={laad} />;
    if (!rijen) return <Laden />;
    if (rijen.length === 0) return <Leeg tekst="Geen winkelverkopen in deze periode." />;

    const dagenPerWeekdag = new Map(rijen.map((r) => [r.weekdag, r.dagen]));
    const weekdag = perWeekdag && gekozen !== null && dagenPerWeekdag.has(gekozen) ? gekozen : null;

    const dagBalken: Balk[] = [...dagenPerWeekdag].map(([wd, dagen]) => {
        const vanDag = rijen.filter((r) => r.weekdag === wd);
        return {
            sleutel: wd,
            label: WEEKDAGEN[wd],
            bonnen: som(vanDag, (r) => r.bonnen) / dagen,
            omzet: som(vanDag, (r) => r.omzet) / dagen,
        };
    });

    const voorUren = weekdag === null ? rijen : rijen.filter((r) => r.weekdag === weekdag);
    const openDagen = weekdag === null ? som([...dagenPerWeekdag.values()], (d) => d) : dagenPerWeekdag.get(weekdag)!;
    const totaalBonnen = som(voorUren, (r) => r.bonnen);

    const alleUren = [...new Set(voorUren.map((r) => r.uur))].sort((a, b) => a - b).map((uur) => {
        const inUur = voorUren.filter((r) => r.uur === uur);
        return { uur, bonnen: som(inUur, (r) => r.bonnen), omzet: som(inUur, (r) => r.omzet) };
    });
    const uren = alleUren.filter((u) => u.bonnen >= totaalBonnen * MINIMAAL_AANDEEL);
    const buiten = totaalBonnen - som(uren, (u) => u.bonnen);

    return (
        <div className="space-y-3">
            <p className="text-sm text-slate-600">
                Alleen winkelverkoop. {perWeekdag && "De getallen zijn gemiddelden per dag dat de winkel open was."}
            </p>

            {perWeekdag && (
                <Balken
                    titel="Per dag"
                    uitleg="Tik op een dag om de uren van die dag te zien."
                    balken={dagBalken}
                    gekozen={weekdag}
                    kies={(wd) => setGekozen(wd === weekdag ? null : wd)}
                />
            )}

            <Balken
                titel={weekdag === null ? "Per uur" : `Per uur op ${WEEKDAGEN[weekdag]}`}
                uitleg={buiten > 0 ? `Buiten deze uren: ${buiten} ${buiten === 1 ? "bon" : "bonnen"} in totaal.` : undefined}
                balken={uren.map((u) => ({
                    sleutel: u.uur,
                    label: `${u.uur}–${u.uur + 1} uur`,
                    bonnen: u.bonnen / openDagen,
                    omzet: u.omzet / openDagen,
                }))}
            />
        </div>
    );
}

function Balken({ titel, uitleg, balken, gekozen = null, kies }: {
    titel: string;
    uitleg?: string;
    balken: Balk[];
    gekozen?: number | null;
    kies?: (sleutel: number) => void;
}) {
    const hoogste = Math.max(...balken.map((b) => b.bonnen));

    return (
        <section className="bg-white/90 rounded-xl border border-gray-200 shadow-sm p-3 sm:p-4">
            <div className="flex items-baseline justify-between gap-3">
                <h2 className="font-bold text-slate-900">{titel}</h2>
                <span className="text-sm text-slate-500">bonnen · omzet</span>
            </div>
            {uitleg && <p className="text-sm text-slate-500">{uitleg}</p>}
            <div className="mt-2">
                {balken.map((b) => {
                    const inhoud = (
                        <>
                            <span className="w-24 shrink-0 text-left text-sm text-slate-700">{b.label}</span>
                            <span className="flex-1">
                                <span
                                    className="block h-4 rounded-r bg-[#2a78d6]"
                                    style={{
                                        width: `${Math.max(1, (b.bonnen / hoogste) * 100)}%`,
                                        opacity: gekozen === null || gekozen === b.sleutel ? 1 : 0.35,
                                    }}
                                />
                            </span>
                            <span className="w-10 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-900">
                                {b.bonnen.toLocaleString("nl-NL", { maximumFractionDigits: b.bonnen < 10 ? 1 : 0 })}
                            </span>
                            <span className="w-20 shrink-0 text-right text-sm tabular-nums text-slate-500">{euro(b.omzet)}</span>
                        </>
                    );
                    const rij = "flex w-full items-center gap-2";
                    return kies ? (
                        <button
                            key={b.sleutel}
                            onClick={() => kies(b.sleutel)}
                            aria-pressed={gekozen === b.sleutel}
                            className={`${rij} min-h-[44px] rounded-lg hover:bg-gray-50`}
                        >
                            {inhoud}
                        </button>
                    ) : (
                        <div key={b.sleutel} className={`${rij} min-h-[34px]`}>{inhoud}</div>
                    );
                })}
            </div>
        </section>
    );
}
