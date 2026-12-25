"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { Foutmelding, Laden, Leeg, dagLabel, useOverzicht, vanTekst } from "./onderdelen";

type StilRij = { id: string; naam: string; eenheid: "STUK" | "KILO"; laatst_verkocht: string | null };

function laatstTekst(datum: string | null): string {
    if (!datum) return "Nooit verkocht";
    const jaar = vanTekst(datum).getFullYear();
    return `Laatst verkocht ${dagLabel(datum)}${jaar === new Date().getFullYear() ? "" : ` ${jaar}`}`;
}

/** Zet producten in of uit de kassa en geeft terug welke echt zijn aangepast. */
async function zetActief(ids: string[], actief: boolean): Promise<string[]> {
    const { data, error } = await supabase.from("products").update({ is_active: actief }).in("id", ids).select("id");
    if (error) throw new Error(error.message);
    return (data ?? []).map((p: { id: string }) => p.id);
}

export default function Stilliggend() {
    const [dagen, setDagen] = useState(60);
    const { rijen, fout, laad } = useOverzicht<StilRij>("overzicht_stil", { p_dagen: dagen });
    const [gekozen, setGekozen] = useState<Set<string>>(new Set());
    const [bezig, setBezig] = useState(false);
    const [verborgen, setVerborgen] = useState<string[]>([]);
    const [melding, setMelding] = useState<string | null>(null);

    function wissel(id: string) {
        setGekozen((oud) => {
            const nieuw = new Set(oud);
            if (!nieuw.delete(id)) nieuw.add(id);
            return nieuw;
        });
    }

    async function pasAan(ids: string[], actief: boolean) {
        setBezig(true);
        setMelding(null);
        try {
            const gelukt = await zetActief(ids, actief);
            setVerborgen(actief ? [] : gelukt);
            setGekozen(new Set());
            if (gelukt.length < ids.length) {
                setMelding(`${ids.length - gelukt.length} van de ${ids.length} producten konden niet worden aangepast.`);
            }
            await laad();
        } catch (err) {
            setMelding(`Aanpassen is niet gelukt: ${err instanceof Error ? err.message : "onbekende fout"}`);
        }
        setBezig(false);
    }

    const allesGekozen = !!rijen && rijen.length > 0 && gekozen.size === rijen.length;

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="stil-dagen" className="text-sm text-slate-700">
                    Niet verkocht in de laatste
                </label>
                <select
                    id="stil-dagen"
                    value={dagen}
                    onChange={(e) => {
                        setDagen(Number(e.target.value));
                        setGekozen(new Set());
                    }}
                    className="min-h-[44px] border border-gray-300 rounded-lg px-3 bg-white text-base text-slate-900"
                >
                    {[30, 60, 90, 180].map((d) => (
                        <option key={d} value={d}>
                            {d} dagen
                        </option>
                    ))}
                </select>
            </div>
            <p className="text-sm text-slate-600">
                Haal je een product eruit, dan verdwijnt het alleen uit de kassa. De verkoopcijfers blijven bewaard en je zet
                het terug via Kassa → Archief.
            </p>

            {verborgen.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-green-300 bg-green-50 px-3 py-2 text-slate-800">
                    <span>
                        {verborgen.length} {verborgen.length === 1 ? "product" : "producten"} uit de kassa gehaald.
                    </span>
                    <button
                        onClick={() => pasAan(verborgen, true)}
                        disabled={bezig}
                        className="min-h-[44px] px-3 font-semibold text-green-800 underline disabled:opacity-50"
                    >
                        Ongedaan maken
                    </button>
                </div>
            )}
            {melding && <p className="rounded-xl border border-red-300 bg-red-50 p-3 text-red-700">{melding}</p>}

            {fout ? (
                <Foutmelding tekst={fout} opnieuw={laad} />
            ) : !rijen ? (
                <Laden />
            ) : rijen.length === 0 ? (
                <Leeg tekst="Alles in de kassa is in deze periode verkocht." />
            ) : (
                <>
                    <div className="bg-white/90 rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                        <label className="flex min-h-[44px] cursor-pointer items-center gap-3 bg-gray-50 px-3 sm:px-4 text-sm font-semibold text-slate-700">
                            <input
                                type="checkbox"
                                checked={allesGekozen}
                                onChange={() => setGekozen(allesGekozen ? new Set() : new Set(rijen.map((r) => r.id)))}
                                className="h-5 w-5 accent-green-600"
                            />
                            Alles kiezen ({rijen.length})
                        </label>
                        <ul className="divide-y divide-gray-200 border-t border-gray-200">
                            {rijen.map((r) => (
                                <li key={r.id}>
                                    <label className="flex min-h-[52px] cursor-pointer items-center gap-3 px-3 sm:px-4 py-2 hover:bg-gray-50">
                                        <input
                                            type="checkbox"
                                            checked={gekozen.has(r.id)}
                                            onChange={() => wissel(r.id)}
                                            className="h-5 w-5 shrink-0 accent-green-600"
                                        />
                                        <span className="min-w-0">
                                            <span className="block text-slate-900">
                                                {r.naam}{" "}
                                                <span className="text-sm text-slate-500">per {r.eenheid === "KILO" ? "kilo" : "stuk"}</span>
                                            </span>
                                            <span className="block text-sm text-slate-500">{laatstTekst(r.laatst_verkocht)}</span>
                                        </span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    </div>

                    {gekozen.size > 0 && (
                        <div className="sticky bottom-3 z-30">
                            <button
                                onClick={() => pasAan([...gekozen], false)}
                                disabled={bezig}
                                className="w-full min-h-[52px] rounded-xl bg-slate-900 text-base font-bold text-white shadow-xl hover:bg-slate-800 disabled:opacity-60"
                            >
                                {bezig
                                    ? "Bezig…"
                                    : `Haal ${gekozen.size} ${gekozen.size === 1 ? "product" : "producten"} uit de kassa`}
                            </button>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
