"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

export function naarTekst(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function vanTekst(s: string): Date {
    const [j, m, d] = s.split("-").map(Number);
    return new Date(j, m - 1, d);
}

export function dagLabel(dag: string): string {
    return vanTekst(dag).toLocaleDateString("nl-NL", { weekday: "short", day: "numeric", month: "short" });
}

export function euro(n: number): string {
    return n.toLocaleString("nl-NL", { style: "currency", currency: "EUR" });
}

/** Bedrag zonder euroteken, voor tabellen waar het anders niet op een telefoon past. */
export function getal(n: number): string {
    return n.toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function som<T>(rijen: T[], waarde: (r: T) => number): number {
    return rijen.reduce((s, r) => s + Number(waarde(r)), 0);
}

export function Tegel({ label, bedrag, sub, kleur = "text-slate-900" }: { label: string; bedrag: string; sub?: string; kleur?: string }) {
    return (
        <div className="bg-white/90 rounded-xl border border-gray-200 shadow-sm p-3 sm:p-4">
            <div className="text-sm text-slate-600">{label}</div>
            <div className={`text-xl sm:text-2xl font-bold tabular-nums ${kleur}`}>{bedrag}</div>
            {sub && <div className="text-xs sm:text-sm text-slate-500">{sub}</div>}
        </div>
    );
}

export function Leeg({ tekst }: { tekst: string }) {
    return (
        <p className="rounded-xl border border-gray-200 bg-white/90 py-10 px-4 text-center text-slate-500">{tekst}</p>
    );
}

export function Foutmelding({ tekst, opnieuw }: { tekst: string; opnieuw: () => void }) {
    return (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-700">
            {tekst}
            <button onClick={opnieuw} className="ml-3 min-h-[44px] underline font-semibold">
                Opnieuw proberen
            </button>
        </div>
    );
}

export function Laden() {
    return <p className="py-12 text-center text-slate-500">Laden…</p>;
}

/** Haalt een overzicht op en negeert antwoorden die door een nieuwere vraag zijn ingehaald. */
export function useOverzicht<T>(functie: string, argumenten: Record<string, string | number>) {
    const [rijen, setRijen] = useState<T[] | null>(null);
    const [fout, setFout] = useState<string | null>(null);
    const laatste = useRef(0);
    const sleutel = JSON.stringify(argumenten);

    const laad = useCallback(async () => {
        const nummer = ++laatste.current;
        setRijen(null);
        setFout(null);
        const { data, error } = await supabase.rpc(functie, JSON.parse(sleutel));
        if (nummer !== laatste.current) return;
        if (error) setFout(`De cijfers konden niet worden geladen: ${error.message}`);
        else setRijen((data ?? []) as T[]);
    }, [functie, sleutel]);

    useEffect(() => {
        laad();
    }, [laad]);

    return { rijen, fout, laad };
}
