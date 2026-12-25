"use client";

import { Foutmelding, Laden, Leeg, euro, naarTekst, useOverzicht, vanTekst } from "./onderdelen";

type MaandRij = { maand: string; omzet: number; inkoop: number; bonnen: number };

const KLEUR = { omzet: "#2a78d6", inkoop: "#e34948" };

function maandNaam(maand: string, metJaar = true): string {
    return vanTekst(maand).toLocaleDateString("nl-NL", { month: "long", ...(metJaar ? { year: "numeric" } : {}) });
}

function verschil(nu: number, vorige: number): string | null {
    if (vorige <= 0) return null;
    const procent = Math.round(((nu - vorige) / vorige) * 100);
    if (procent === 0) return "gelijk aan";
    return `${Math.abs(procent)}% ${procent > 0 ? "meer" : "minder"} dan`;
}

export default function Maanden() {
    const { rijen, fout, laad } = useOverzicht<MaandRij>("overzicht_maanden", { p_maanden: 12 });

    if (fout) return <Foutmelding tekst={fout} opnieuw={laad} />;
    if (!rijen) return <Laden />;
    if (rijen.length === 0) return <Leeg tekst="Nog geen cijfers." />;

    const hoogste = Math.max(1, ...rijen.flatMap((r) => [Number(r.omzet), Number(r.inkoop)]));
    const dezeMaand = naarTekst(new Date()).slice(0, 7);

    return (
        <section className="bg-white/90 rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="flex flex-wrap gap-x-5 gap-y-1 bg-gray-50 px-3 sm:px-4 py-2 text-sm text-slate-700">
                {(["omzet", "inkoop"] as const).map((soort) => (
                    <span key={soort} className="flex items-center gap-2 capitalize">
                        <span className="h-3 w-3 rounded-sm" style={{ backgroundColor: KLEUR[soort] }} />
                        {soort}
                    </span>
                ))}
            </div>
            <ul className="divide-y divide-gray-200">
                {rijen.map((r, i) => {
                    const omzet = Number(r.omzet);
                    const inkoop = Number(r.inkoop);
                    const vorige = rijen[i + 1];
                    const loopt = r.maand.startsWith(dezeMaand);
                    const omzetVerschil = vorige && !loopt ? verschil(omzet, Number(vorige.omzet)) : null;
                    return (
                        <li key={r.maand} className="px-3 sm:px-4 py-3">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                                <h2 className="font-semibold text-slate-900">
                                    <span className="capitalize">{maandNaam(r.maand)}</span>
                                    {loopt && <span className="ml-2 text-sm font-normal text-slate-500">loopt nog</span>}
                                </h2>
                                <span className="text-sm text-slate-600">
                                    Omzet min inkoop{" "}
                                    <strong className="tabular-nums text-slate-900">{euro(omzet - inkoop)}</strong>
                                </span>
                            </div>
                            <div className="mt-2 space-y-0.5">
                                <MaandBalk bedrag={omzet} hoogste={hoogste} kleur={KLEUR.omzet} naam="Omzet" />
                                <MaandBalk bedrag={inkoop} hoogste={hoogste} kleur={KLEUR.inkoop} naam="Inkoop" />
                            </div>
                            <p className="mt-1.5 text-sm text-slate-500">
                                {omzetVerschil && `Omzet ${omzetVerschil} ${maandNaam(vorige.maand, false)}. `}
                                {omzet > 0 && `Inkoop is ${Math.round((inkoop / omzet) * 100)}% van de omzet.`}
                            </p>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

function MaandBalk({ bedrag, hoogste, kleur, naam }: { bedrag: number; hoogste: number; kleur: string; naam: string }) {
    return (
        <div className="flex items-center gap-2">
            <span className="sr-only">{naam}</span>
            <span className="flex-1">
                <span className="block h-3.5 rounded-r" style={{ width: `${(bedrag / hoogste) * 100}%`, backgroundColor: kleur }} />
            </span>
            <span className="w-24 shrink-0 text-right text-sm tabular-nums text-slate-900">{euro(bedrag)}</span>
        </div>
    );
}
