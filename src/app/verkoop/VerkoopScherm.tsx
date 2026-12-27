"use client";

import { useEffect, useState } from "react";
import { supabase, deleteRowById } from "@/lib/supabase";
import { euro } from "../overzicht/onderdelen";

type SaleType = "WINKEL" | "BESTELLING" | "BEDRIJF";

type ReceiptItem = {
    id: string;
    product_id: string;
    unit_price: number;
    quantity: number | null;
    weight_kg: number | null;
    line_total: number;
    unit: string;
    product_name?: string;
};

type Receipt = {
    id: string;
    created_at: string;
    total_gross: number;
    note: string | null;
    sale_type: SaleType;
    betaalwijze: "PIN" | "CONTANT" | null;
    items?: ReceiptItem[];
};

type PurchaseOrder = {
    id: string;
    created_at: string;
    total_amount: number;
    supplier: string | null;
    note: string | null;
};

type BetaalTotaal = { verkooptype: SaleType; betaalwijze: Receipt["betaalwijze"]; bedrag: number };

type ReceiptsByType = {
    winkel: Receipt[];
    bestelling: Receipt[];
    bedrijf: Receipt[];
};

type Totals = {
    winkel: number;
    bestelling: number;
    bedrijf: number;
    totaalVerkoop: number;
    totaalInkoop: number;
    winst: number;
};

type DateRange = {
    start: Date;
    end: Date;
};

type PeriodeKost = {
    kostenpost_id: string;
    naam: string;
    type: string;
    bedrag: number;
};

// PostgREST geeft per verzoek hooguit 1000 rijen terug; een hogere .limit()
// wordt stil genegeerd. Daarom halen we in blokken op tot alles binnen is.
const PAGINA_GROOTTE = 1000;

async function haalAllePaginas<T>(
    pagina: (van: number, tot: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
    const alles: T[] = [];
    for (let van = 0; ; van += PAGINA_GROOTTE) {
        const { data, error } = await pagina(van, van + PAGINA_GROOTTE - 1);
        if (error) throw new Error(error.message);
        alles.push(...(data || []));
        if (!data || data.length < PAGINA_GROOTTE) return alles;
    }
}

// Lange lijsten tonen we in stukken, anders loopt een tablet vast op 14.000 bonnen.
const LIJST_STAP = 100;

// Helper functie om datum string (YYYY-MM-DD) te parsen als lokale tijd (niet UTC)
function parseDateLocal(dateString: string): Date {
    const [year, month, day] = dateString.split('-').map(Number);
    return new Date(year, month - 1, day);
}

// Helper functie om Date object te formatteren naar YYYY-MM-DD voor input
function formatDateForInput(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

// Helper functie om Date te converteren naar ISO string met lokale tijd (voorkomt timezone shift)
function toLocalISOString(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${ms}`;
}

export default function VerkoopScherm({ alleenWinkel }: { alleenWinkel: boolean }) {
    const [receipts, setReceipts] = useState<ReceiptsByType>({
        winkel: [],
        bestelling: [],
        bedrijf: [],
    });
    const [betaalTotalen, setBetaalTotalen] = useState<BetaalTotaal[]>([]);
    const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
    const [totals, setTotals] = useState<Totals>({
        winkel: 0,
        bestelling: 0,
        bedrijf: 0,
        totaalVerkoop: 0,
        totaalInkoop: 0,
        winst: 0,
    });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selectedPeriod, setSelectedPeriod] = useState<"vandaag" | "week" | "maand" | "custom" | "alles">("vandaag");
    const [expandedReceipt, setExpandedReceipt] = useState<string | null>(null);
    const [receiptItems, setReceiptItems] = useState<Record<string, ReceiptItem[]>>({});
    const [loadingItems, setLoadingItems] = useState<Record<string, boolean>>({});
    const [zichtbaar, setZichtbaar] = useState<Record<string, number>>({});

    // Custom date range
    const [customDateRange, setCustomDateRange] = useState<DateRange>({
        start: new Date(),
        end: new Date(),
    });
    const [showCustomDatePicker, setShowCustomDatePicker] = useState(false);

    // Filters
    const [searchQuery, setSearchQuery] = useState("");
    const [minAmount, setMinAmount] = useState("");
    const [maxAmount, setMaxAmount] = useState("");
    const [selectedType, setSelectedType] = useState<SaleType | "ALLES">("ALLES");

    // Database counts (uit RPC functie, voor correcte totalen)
    const [dbCounts, setDbCounts] = useState({
        totaalTransacties: 0,
        winkelCount: 0,
        bestellingCount: 0,
        bedrijfCount: 0,
        inkoopCount: 0,
    });

    // Statistieken
    const [stats, setStats] = useState({
        gemiddeldeBon: 0,
        hoogsteBon: 0,
        laagsteBon: 0,
        totaalTransacties: 0,
        gemiddeldeInkoop: 0,
        winstMarge: 0,
    });

    // Vaste kosten (datum-correct uit de database via get_kosten_voor_periode)
    const [vasteKosten, setVasteKosten] = useState<PeriodeKost[]>([]);

    // Inklapbare secties
    const [collapsedSections, setCollapsedSections] = useState({
        winkel: false,
        bestelling: false,
        bedrijf: false,
        inkoop: false,
        vasteKosten: false,
    });

    function toggleSection(section: 'winkel' | 'bestelling' | 'bedrijf' | 'inkoop' | 'vasteKosten') {
        setCollapsedSections(prev => ({
            ...prev,
            [section]: !prev[section]
        }));
    }

    // Bereken het aantal dagen in de geselecteerde periode
    function calculateDaysInPeriod(): number {
        const now = new Date();

        if (selectedPeriod === "vandaag") {
            return 1;
        } else if (selectedPeriod === "week") {
            const dayOfWeek = now.getDay(); // 0=zo, 1=ma, ...
            const daysSinceMonday = dayOfWeek === 0 ? 7 : dayOfWeek; // zo=7 dagen
            return daysSinceMonday;
        } else if (selectedPeriod === "maand") {
            return now.getDate(); // dag van de maand (1-31)
        } else if (selectedPeriod === "custom") {
            const start = new Date(customDateRange.start);
            start.setHours(0, 0, 0, 0);
            const end = new Date(customDateRange.end);
            end.setHours(0, 0, 0, 0);
            const diffMs = end.getTime() - start.getTime();
            return Math.max(1, Math.round(diffMs / (1000 * 60 * 60 * 24)) + 1);
        } else if (selectedPeriod === "alles") {
            // Gebruik eerste transactie of 1 jan 2020 als fallback
            const allReceipts = [...receipts.winkel, ...receipts.bestelling, ...receipts.bedrijf];
            const allDates = [
                ...allReceipts.map(r => new Date(r.created_at)),
                ...purchaseOrders.map(p => new Date(p.created_at)),
            ];
            if (allDates.length === 0) return 1;
            const earliest = new Date(Math.min(...allDates.map(d => d.getTime())));
            earliest.setHours(0, 0, 0, 0);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const diffMs = today.getTime() - earliest.getTime();
            return Math.max(1, Math.round(diffMs / (1000 * 60 * 60 * 24)) + 1);
        }
        return 1;
    }

    // Vaste kosten voor de geselecteerde periode (datum-correct opgehaald in loadData)
    const dagenInPeriode = calculateDaysInPeriod();
    const vasteKostenVoorPeriode = vasteKosten.reduce((sum, k) => sum + Number(k.bedrag), 0);
    // BTW (9%) af te dragen — indicator: prijzen zijn incl. BTW, dus 9/109 over de marge
    // (verkoop-BTW minus inkoop-BTW = 9/109 x bruto winst). Officiële aangifte doet de boekhouder.
    const btwAfTeDragen = totals.winst * (9 / 109);
    const nettoWinst = totals.winst - btwAfTeDragen - vasteKostenVoorPeriode;

    useEffect(() => {
        loadData();
    }, [selectedPeriod, customDateRange]);

    useEffect(() => {
        calculateStats();
    }, [receipts, purchaseOrders, dbCounts, totals, vasteKostenVoorPeriode]);

    async function loadData() {
        setLoading(true);
        setError(null);

        try {
            // Bepaal datum filter
            let startDate: string | null = null;
            let endDate: string | null = null;
            const now = new Date();

            if (selectedPeriod === "vandaag") {
                // Vandaag: 00:00 vandaag tot einde van vandaag
                const today = new Date(now);
                today.setHours(0, 0, 0, 0);
                startDate = toLocalISOString(today);

                const endOfToday = new Date(now);
                endOfToday.setHours(23, 59, 59, 999);
                endDate = toLocalISOString(endOfToday);
            } else if (selectedPeriod === "week") {
                // Deze week: maandag van deze week tot vandaag (einde van de dag)
                const today = new Date(now);
                const dayOfWeek = today.getDay(); // 0 = zondag, 1 = maandag, etc.
                const daysToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1; // Zondag = 6 dagen terug naar maandag

                const monday = new Date(today);
                monday.setDate(today.getDate() - daysToMonday);
                monday.setHours(0, 0, 0, 0);
                startDate = toLocalISOString(monday);

                const endOfToday = new Date(now);
                endOfToday.setHours(23, 59, 59, 999);
                endDate = toLocalISOString(endOfToday);
            } else if (selectedPeriod === "maand") {
                // Deze maand: 1e van de maand tot vandaag (einde van de dag)
                const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
                startDate = toLocalISOString(firstOfMonth);

                const endOfToday = new Date(now);
                endOfToday.setHours(23, 59, 59, 999);
                endDate = toLocalISOString(endOfToday);
            } else if (selectedPeriod === "custom") {
                // Custom: gebruik de geselecteerde datums
                const customStart = new Date(customDateRange.start);
                customStart.setHours(0, 0, 0, 0);
                startDate = toLocalISOString(customStart);

                const customEnd = new Date(customDateRange.end);
                customEnd.setHours(23, 59, 59, 999);
                endDate = toLocalISOString(customEnd);
            } else if (selectedPeriod === "alles") {
                // Alles: gebruik een hele grote range (2020 tot ver in de toekomst)
                startDate = "2020-01-01T00:00:00.000";
                endDate = "2099-12-31T23:59:59.999";
            }

            // Haal TOTALEN op via database functie (omzeilt 1000 row limiet).
            // Een medewerker krijgt deze niet: daar zitten ook inkoop en de andere
            // verkooptypes in. Zijn winkeltotalen rekenen we uit de bonnen zelf.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let totalsResult: any = null;

            if (startDate && endDate && !alleenWinkel) {
                const { data: rpcData, error: rpcError } = await supabase
                    .rpc('get_period_totals', {
                        start_date: startDate,
                        end_date: endDate
                    });

                if (rpcError) {
                    console.error('RPC error:', rpcError);
                } else {
                    totalsResult = rpcData;
                }
            }

            // Dezelfde bron als Overzicht, zodat pin en contant op beide schermen gelijk zijn
            const { data: betaalData, error: betaalError } = await supabase.rpc("overzicht_betaalwijze", {
                p_start: startDate!.slice(0, 10),
                p_eind: endDate!.slice(0, 10),
            });
            if (betaalError) console.error("Betaalwijze RPC error:", betaalError);
            setBetaalTotalen((betaalData ?? []) as BetaalTotaal[]);

            // Laad alle verkopen (receipts) van de periode, ook boven de 1000
            const receiptsData = await haalAllePaginas<Receipt>((van, tot) => {
                let receiptsQuery = supabase
                    .from("receipts")
                    .select("id, created_at, total_gross, note, sale_type, betaalwijze");

                if (alleenWinkel) {
                    receiptsQuery = receiptsQuery.eq("sale_type", "WINKEL");
                }

                if (startDate) {
                    receiptsQuery = receiptsQuery.gte("created_at", startDate);
                }

                if (endDate) {
                    receiptsQuery = receiptsQuery.lte("created_at", endDate);
                }

                return receiptsQuery
                    .order("created_at", { ascending: false })
                    .order("id", { ascending: true })
                    .range(van, tot);
            });

            // Groepeer verkopen per type (alleen voor weergave in de lijst)
            const groupedReceipts: ReceiptsByType = {
                winkel: [],
                bestelling: [],
                bedrijf: [],
            };

            (receiptsData || []).forEach((receipt: Receipt) => {
                const type = receipt.sale_type || "WINKEL";

                if (type === "WINKEL") {
                    groupedReceipts.winkel.push(receipt);
                } else if (type === "BESTELLING") {
                    groupedReceipts.bestelling.push(receipt);
                } else if (type === "BEDRIJF") {
                    groupedReceipts.bedrijf.push(receipt);
                }
            });

            // Laad alle inkopen (purchase_orders) van de periode; niet voor een medewerker
            const purchasesData = alleenWinkel ? [] : await haalAllePaginas<PurchaseOrder>((van, tot) => {
                let purchasesQuery = supabase
                    .from("purchase_orders")
                    .select("id, created_at, total_amount, supplier, note");

                if (startDate) {
                    purchasesQuery = purchasesQuery.gte("created_at", startDate);
                }

                if (endDate) {
                    purchasesQuery = purchasesQuery.lte("created_at", endDate);
                }

                return purchasesQuery
                    .order("created_at", { ascending: false })
                    .order("id", { ascending: true })
                    .range(van, tot);
            });

            setReceipts(groupedReceipts);
            setPurchaseOrders(purchasesData);
            setZichtbaar({});

            // Vaste kosten voor deze periode ophalen (datum-correct, geen terugwerkende kracht)
            if (alleenWinkel) {
                setVasteKosten([]);
            } else {
                const nowD = new Date();
                let kStart = new Date(nowD);
                const kEnd = new Date(nowD);
                if (selectedPeriod === "week") {
                    const dow = nowD.getDay();
                    const back = dow === 0 ? 6 : dow - 1;
                    kStart = new Date(nowD);
                    kStart.setDate(nowD.getDate() - back);
                } else if (selectedPeriod === "maand") {
                    kStart = new Date(nowD.getFullYear(), nowD.getMonth(), 1);
                } else if (selectedPeriod === "custom") {
                    kStart = new Date(customDateRange.start);
                    kEnd.setTime(new Date(customDateRange.end).getTime());
                } else if (selectedPeriod === "alles") {
                    const alleDatums = [
                        ...receiptsData.map((r) => new Date(r.created_at)),
                        ...purchasesData.map((p) => new Date(p.created_at)),
                    ];
                    kStart = alleDatums.length > 0
                        ? new Date(Math.min(...alleDatums.map(d => d.getTime())))
                        : new Date(2020, 0, 1);
                }

                const { data: kostenData, error: kostenError } = await supabase
                    .rpc('get_kosten_voor_periode', {
                        p_start: formatDateForInput(kStart),
                        p_end: formatDateForInput(kEnd),
                    });

                if (kostenError) {
                    console.error('Kosten RPC error:', kostenError);
                    setVasteKosten([]);
                } else {
                    setVasteKosten((kostenData || []) as PeriodeKost[]);
                }
            }

            // Gebruik totalen uit database functie (correct!) of fallback naar lokale berekening
            if (totalsResult) {
                setTotals({
                    winkel: totalsResult.winkel_verkoop || 0,
                    bestelling: totalsResult.bestelling_verkoop || 0,
                    bedrijf: totalsResult.bedrijf_verkoop || 0,
                    totaalVerkoop: totalsResult.totaal_verkoop || 0,
                    totaalInkoop: totalsResult.totaal_inkoop || 0,
                    winst: (totalsResult.totaal_verkoop || 0) - (totalsResult.totaal_inkoop || 0),
                });

                // Update database counts voor correcte statistieken
                setDbCounts({
                    totaalTransacties: totalsResult.totaal_transacties || 0,
                    winkelCount: totalsResult.winkel_count || 0,
                    bestellingCount: totalsResult.bestelling_count || 0,
                    bedrijfCount: totalsResult.bedrijf_count || 0,
                    inkoopCount: totalsResult.inkoop_count || 0,
                });
            } else {
                // Fallback: lokale berekening (alleen als RPC niet werkt)
                // (ook de weg voor een medewerker; de lijsten zijn compleet, dus dit klopt)
                const totaalVerkoop = receiptsData.reduce((sum, r) => sum + Number(r.total_gross), 0);
                const totaalInkoop = purchasesData.reduce((sum, p) => sum + Number(p.total_amount), 0);

                setTotals({
                    winkel: groupedReceipts.winkel.reduce((sum, r) => sum + Number(r.total_gross), 0),
                    bestelling: groupedReceipts.bestelling.reduce((sum, r) => sum + Number(r.total_gross), 0),
                    bedrijf: groupedReceipts.bedrijf.reduce((sum, r) => sum + Number(r.total_gross), 0),
                    totaalVerkoop,
                    totaalInkoop,
                    winst: totaalVerkoop - totaalInkoop,
                });

                // Fallback counts
                setDbCounts({
                    totaalTransacties: receiptsData.length,
                    winkelCount: groupedReceipts.winkel.length,
                    bestellingCount: groupedReceipts.bestelling.length,
                    bedrijfCount: groupedReceipts.bedrijf.length,
                    inkoopCount: purchasesData.length,
                });
            }

        } catch (err) {
            setError(err instanceof Error ? err.message : "Er is een fout opgetreden");
        } finally {
            setLoading(false);
        }
    }

    async function loadReceiptItems(receiptId: string) {
        if (receiptItems[receiptId]) return;

        setLoadingItems(prev => ({ ...prev, [receiptId]: true }));

        try {
            const { data: items, error: itemsError } = await supabase
                .from("receipt_items")
                .select(`
                    id,
                    product_id,
                    unit_price,
                    quantity,
                    weight_kg,
                    line_total,
                    unit
                `)
                .eq("receipt_id", receiptId);

            if (itemsError) throw itemsError;

            const productIds = (items || []).map(item => item.product_id);
            if (productIds.length > 0) {
                const { data: products } = await supabase
                    .from("products")
                    .select("id, name")
                    .in("id", productIds);

                const productMap = new Map(
                    (products || []).map(p => [p.id, p.name])
                );

                const enrichedItems = (items || []).map(item => ({
                    ...item,
                    product_name: productMap.get(item.product_id) || "Onbekend product",
                }));

                setReceiptItems(prev => ({ ...prev, [receiptId]: enrichedItems }));
            }
        } catch (err) {
            console.error("Fout bij laden items:", err);
        } finally {
            setLoadingItems(prev => ({ ...prev, [receiptId]: false }));
        }
    }

    function toggleReceiptExpansion(receiptId: string) {
        if (expandedReceipt === receiptId) {
            setExpandedReceipt(null);
        } else {
            setExpandedReceipt(receiptId);
            loadReceiptItems(receiptId);
        }
    }

    function calculateStats() {
        const allReceipts = [...receipts.winkel, ...receipts.bestelling, ...receipts.bedrijf];

        if (dbCounts.totaalTransacties === 0 && allReceipts.length === 0) {
            setStats({
                gemiddeldeBon: 0,
                hoogsteBon: 0,
                laagsteBon: 0,
                totaalTransacties: 0,
                gemiddeldeInkoop: 0,
                winstMarge: 0,
            });
            return;
        }

        // Min/max uit de bonnen zelf; die zijn sinds het ophalen in blokken compleet
        const receiptTotals = allReceipts.map(r => r.total_gross);
        const max = receiptTotals.length > 0 ? Math.max(...receiptTotals) : 0;
        const min = receiptTotals.length > 0 ? Math.min(...receiptTotals) : 0;

        // Gebruik database totalen voor correcte gemiddeldes
        const totaalTransacties = dbCounts.totaalTransacties || allReceipts.length;
        const gemiddeldeBon = totaalTransacties > 0
            ? totals.totaalVerkoop / totaalTransacties
            : 0;

        const inkoopCount = dbCounts.inkoopCount || purchaseOrders.length;
        const gemiddeldeInkoop = inkoopCount > 0
            ? totals.totaalInkoop / inkoopCount
            : 0;

        const winstMarge = totals.totaalVerkoop > 0
            ? (nettoWinst / totals.totaalVerkoop) * 100
            : 0;

        setStats({
            gemiddeldeBon,
            hoogsteBon: max,
            laagsteBon: min,
            totaalTransacties,
            gemiddeldeInkoop,
            winstMarge,
        });
    }

    function formatDate(dateString: string) {
        const date = new Date(dateString);
        return date.toLocaleString("nl-NL", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        });
    }

    function formatDateShort(dateString: string) {
        const date = new Date(dateString);
        return date.toLocaleDateString("nl-NL", {
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
        });
    }

    async function deleteReceipt(receiptId: string) {
        if (!confirm("Weet je zeker dat je deze verkoop wilt verwijderen?")) return;

        try {
            const { error: itemsError } = await supabase
                .from("receipt_items")
                .delete()
                .eq("receipt_id", receiptId);

            if (itemsError) throw itemsError;

            await deleteRowById("receipts", receiptId, "De verkoop");

            await loadData();
            setExpandedReceipt(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Fout bij verwijderen");
        }
    }

    function exportToCSV() {
        const allReceipts = [...receipts.winkel, ...receipts.bestelling, ...receipts.bedrijf];

        const csvContent = [
            ["Type", "Datum", "Bedrag", "Opmerking"],
            ...allReceipts.map(receipt => [
                "Verkoop",
                formatDate(receipt.created_at),
                receipt.total_gross.toFixed(2),
                receipt.note || "",
            ]),
            ...purchaseOrders.map(purchase => [
                "Inkoop",
                formatDate(purchase.created_at),
                `-${purchase.total_amount.toFixed(2)}`,
                purchase.supplier || "",
            ])
        ].map(row => row.join(",")).join("\n");

        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const link = document.createElement("a");
        const url = URL.createObjectURL(blob);
        link.setAttribute("href", url);
        link.setAttribute("download", `verkoop_inkoop_${new Date().toISOString().split('T')[0]}.csv`);
        link.style.visibility = "hidden";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    function getFilteredReceipts(receiptsList: Receipt[]) {
        return receiptsList.filter(receipt => {
            if (selectedType !== "ALLES" && receipt.sale_type !== selectedType) return false;
            if (minAmount && receipt.total_gross < parseFloat(minAmount)) return false;
            if (maxAmount && receipt.total_gross > parseFloat(maxAmount)) return false;
            if (searchQuery && receipt.note) {
                return receipt.note.toLowerCase().includes(searchQuery.toLowerCase());
            }
            return true;
        });
    }

    function ReceiptsSection({
                                 title,
                                 receipts,
                                 color,
                                 bgColor,
                                 saleType,
                                 isCollapsed,
                                 onToggle
                             }: {
        title: string;
        receipts: Receipt[];
        color: string;
        bgColor: string;
        saleType: SaleType;
        isCollapsed: boolean;
        onToggle: () => void;
    }) {
        const filteredReceipts = getFilteredReceipts(receipts);
        const sectionTotal = filteredReceipts.reduce((sum, receipt) => sum + Number(receipt.total_gross), 0);
        const aantalZichtbaar = zichtbaar[saleType] ?? LIJST_STAP;
        const vanWijze = (wijze: "PIN" | "CONTANT") =>
            betaalTotalen
                .filter(b => b.verkooptype === saleType && b.betaalwijze === wijze)
                .reduce((sum, b) => sum + Number(b.bedrag), 0);
        const pin = vanWijze("PIN");
        const contant = vanWijze("CONTANT");
        const overig = Math.round((sectionTotal - pin - contant) * 100) / 100;
        const heeftBetaalwijze = betaalTotalen.some(b => b.verkooptype === saleType && b.betaalwijze);

        return (
            <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div
                    className={`${bgColor} px-4 sm:px-6 py-4 border-b border-gray-200 cursor-pointer hover:brightness-95 active:brightness-90 transition`}
                    onClick={onToggle}
                >
                    <div className="flex justify-between items-center gap-3">
                        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                            <span className={`text-lg sm:text-2xl ${color} font-bold`}>
                                {isCollapsed ? "▶" : "▼"}
                            </span>
                            <h2 className={`text-base sm:text-xl font-bold ${color}`}>{title}</h2>
                        </div>
                        <div className="text-right">
                            <div className={`text-lg sm:text-2xl font-bold tabular-nums whitespace-nowrap ${color}`}>
                                {euro(sectionTotal)}
                            </div>
                            <div className="text-sm text-slate-600">
                                {filteredReceipts.length} transactie{filteredReceipts.length !== 1 ? "s" : ""}
                            </div>
                        </div>
                    </div>
                    {heeftBetaalwijze && (
                        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm sm:text-base font-semibold text-slate-900 tabular-nums">
                            <span>💳 Pin {euro(pin)}</span>
                            <span>💵 Contant {euro(contant)}</span>
                            {overig !== 0 && <span className="font-normal text-slate-600">Overig {euro(overig)}</span>}
                        </div>
                    )}
                </div>

                {!isCollapsed && (
                    <div className="p-4 sm:p-6">
                        {filteredReceipts.length === 0 ? (
                            <p className="text-slate-500 text-sm text-center py-8">
                                Geen {title.toLowerCase()} gevonden met de huidige filters.
                            </p>
                        ) : (
                            <div className="space-y-3">
                                {filteredReceipts.slice(0, aantalZichtbaar).map((receipt) => {
                                    const isExpanded = expandedReceipt === receipt.id;
                                    const items = receiptItems[receipt.id] || [];
                                    const isLoadingItems = loadingItems[receipt.id];

                                    return (
                                        <div
                                            key={receipt.id}
                                            className="border border-gray-200 rounded-lg overflow-hidden hover:shadow-md transition"
                                        >
                                            <div
                                                className="p-4 cursor-pointer hover:bg-gray-50 transition"
                                                onClick={() => toggleReceiptExpansion(receipt.id)}
                                            >
                                                <div className="flex justify-between items-start mb-2">
                                                    <div>
                                                        <div className="text-sm text-slate-600 mb-1">
                                                            {formatDateShort(receipt.created_at)}
                                                        </div>
                                                        {receipt.betaalwijze && (
                                                            <span
                                                                className={`inline-block rounded-full px-2.5 py-0.5 text-sm font-semibold ${
                                                                    receipt.betaalwijze === "PIN"
                                                                        ? "bg-blue-100 text-blue-800"
                                                                        : "bg-green-100 text-green-800"
                                                                }`}
                                                            >
                                                                {receipt.betaalwijze === "PIN" ? "💳 Pin" : "💵 Contant"}
                                                            </span>
                                                        )}
                                                        {receipt.note && (
                                                            <div className="text-sm text-slate-700 italic">
                                                                {receipt.note}
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div className="text-right">
                                                        <div className="text-xl font-bold text-slate-900">
                                                            {euro(receipt.total_gross)}
                                                        </div>
                                                        <span className="inline-block text-sm text-blue-600 mt-1 py-1">
                                                            {isExpanded ? "▼ Details" : "▶ Details"}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>

                                            {isExpanded && (
                                                <div className="border-t border-gray-200 bg-gray-50 p-4">
                                                    {isLoadingItems ? (
                                                        <div className="text-center py-4 text-slate-500">Laden...</div>
                                                    ) : items.length === 0 ? (
                                                        <div className="text-center py-4 text-slate-500">Geen items gevonden</div>
                                                    ) : (
                                                        <>
                                                            <div className="mb-3 font-semibold text-slate-700">Producten:</div>
                                                            <div className="space-y-2 mb-4">
                                                                {items.map((item) => (
                                                                    <div
                                                                        key={item.id}
                                                                        className="bg-white rounded p-3 border border-gray-200"
                                                                    >
                                                                        <div className="flex justify-between items-start">
                                                                            <div>
                                                                                <div className="font-medium text-slate-900">
                                                                                    {item.product_name}
                                                                                </div>
                                                                                <div className="text-sm text-slate-600 mt-1">
                                                                                    {euro(item.unit_price)} per {item.unit}
                                                                                </div>
                                                                                {item.quantity !== null && (
                                                                                    <div className="text-sm text-slate-600">
                                                                                        Aantal: {item.quantity} stuks
                                                                                    </div>
                                                                                )}
                                                                                {item.weight_kg !== null && (
                                                                                    <div className="text-sm text-slate-600">
                                                                                        Gewicht: {item.weight_kg} kg
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                            <div className="text-right">
                                                                                <div className="font-bold text-slate-900">
                                                                                    {euro(item.line_total)}
                                                                                </div>
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                ))}
                                                            </div>
                                                            <div className="flex justify-between items-center pt-3 border-t border-gray-300">
                                                                <div className="text-sm text-slate-600">
                                                                    Volledige datum: {formatDate(receipt.created_at)}
                                                                </div>
                                                                {!alleenWinkel && (
                                                                    <button
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            deleteReceipt(receipt.id);
                                                                        }}
                                                                        className="px-3 py-2 min-h-[44px] rounded-lg border border-red-300 text-sm text-red-600 hover:bg-red-50 active:bg-red-100 font-medium transition"
                                                                    >
                                                                        Verwijderen
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                                <MeerTonen
                                    sleutel={saleType}
                                    getoond={aantalZichtbaar}
                                    totaal={filteredReceipts.length}
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    function MeerTonen({ sleutel, getoond, totaal }: { sleutel: string; getoond: number; totaal: number }) {
        if (getoond >= totaal) return null;
        return (
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2 pt-2">
                <span className="text-sm text-slate-500">
                    {getoond} van {totaal} getoond
                </span>
                <button
                    onClick={() => setZichtbaar(prev => ({ ...prev, [sleutel]: getoond + LIJST_STAP }))}
                    className="px-4 py-2.5 min-h-[44px] rounded-lg border border-gray-300 text-slate-700 font-semibold hover:bg-gray-50 active:bg-gray-100 transition"
                >
                    Toon {Math.min(LIJST_STAP, totaal - getoond)} meer
                </button>
            </div>
        );
    }

    // Inkopen sectie
    function PurchasesSection() {
        const isCollapsed = collapsedSections.inkoop;
        const aantalZichtbaar = zichtbaar.INKOOP ?? LIJST_STAP;

        return (
            <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div
                    className="bg-red-50 px-4 sm:px-6 py-4 border-b border-gray-200 cursor-pointer hover:brightness-95 active:brightness-90 transition"
                    onClick={() => toggleSection('inkoop')}
                >
                    <div className="flex justify-between items-center gap-3">
                        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                            <span className="text-lg sm:text-2xl text-red-700 font-bold">
                                {isCollapsed ? "▶" : "▼"}
                            </span>
                            <h2 className="text-base sm:text-xl font-bold text-red-700">Inkopen</h2>
                        </div>
                        <div className="text-right">
                            <div className="text-lg sm:text-2xl font-bold tabular-nums whitespace-nowrap text-red-700">
                                {euro(totals.totaalInkoop)}
                            </div>
                            <div className="text-sm text-slate-600">
                                {purchaseOrders.length} inkoop{purchaseOrders.length !== 1 ? "orders" : "order"}
                            </div>
                        </div>
                    </div>
                </div>

                {!isCollapsed && (
                    <div className="p-4 sm:p-6">
                        {purchaseOrders.length === 0 ? (
                            <p className="text-slate-500 text-sm text-center py-8">
                                Geen inkopen in deze periode.
                            </p>
                        ) : (
                            <div className="space-y-3">
                                {purchaseOrders.slice(0, aantalZichtbaar).map((purchase) => (
                                    <div
                                        key={purchase.id}
                                        className="border border-gray-200 rounded-lg p-4 hover:bg-gray-50 transition"
                                    >
                                        <div className="flex justify-between items-start">
                                            <div>
                                                <div className="text-sm text-slate-600 mb-1">
                                                    {formatDateShort(purchase.created_at)}
                                                </div>
                                                {purchase.supplier && (
                                                    <div className="text-sm text-slate-700 font-medium">
                                                        Leverancier: {purchase.supplier}
                                                    </div>
                                                )}
                                                {purchase.note && (
                                                    <div className="text-sm text-slate-600 italic mt-1">
                                                        {purchase.note}
                                                    </div>
                                                )}
                                            </div>
                                            <div className="text-right">
                                                <div className="text-xl font-bold text-red-700">
                                                    {euro(purchase.total_amount)}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                                <MeerTonen
                                    sleutel="INKOOP"
                                    getoond={aantalZichtbaar}
                                    totaal={purchaseOrders.length}
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    if (loading) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <div className="text-xl text-slate-600">Laden...</div>
            </div>
        );
    }

    const winstColor = nettoWinst >= 0 ? "text-green-600" : "text-red-600";

    return (
        <div className="min-h-screen">
            {error && (
                <div className="fixed top-4 left-4 z-50 bg-red-500 text-white px-6 py-3 rounded-lg shadow-lg max-w-md">
                    {error}
                    <button onClick={() => setError(null)} className="ml-4 underline">
                        Sluiten
                    </button>
                </div>
            )}

            <div className="mx-auto max-w-7xl px-4 py-8">
                {/* Header */}
                <div className="mb-8">
                    <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-6">
                        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
                            {alleenWinkel ? "Winkelverkopen" : "Verkoop & Inkoop overzicht"}
                        </h1>
                        <button
                            onClick={exportToCSV}
                            className="px-4 py-2.5 min-h-[44px] rounded-lg bg-blue-500 text-white font-semibold hover:brightness-110 active:scale-95 transition shadow-md whitespace-nowrap"
                        >
                            📥 Exporteer CSV
                        </button>
                    </div>

                    {/* Periode selectie */}
                    <div className="flex flex-wrap gap-2 mb-6">
                        <button
                            onClick={() => setSelectedPeriod("vandaag")}
                            className={`px-4 py-2.5 min-h-[44px] text-sm rounded-lg font-semibold transition ${
                                selectedPeriod === "vandaag"
                                    ? "bg-blue-500 text-white shadow-md"
                                    : "bg-white text-slate-700 border border-gray-300 hover:bg-gray-50"
                            }`}
                        >
                            Vandaag
                        </button>
                        <button
                            onClick={() => setSelectedPeriod("week")}
                            className={`px-4 py-2.5 min-h-[44px] text-sm rounded-lg font-semibold transition ${
                                selectedPeriod === "week"
                                    ? "bg-blue-500 text-white shadow-md"
                                    : "bg-white text-slate-700 border border-gray-300 hover:bg-gray-50"
                            }`}
                        >
                            Deze week
                        </button>
                        <button
                            onClick={() => setSelectedPeriod("maand")}
                            className={`px-4 py-2.5 min-h-[44px] text-sm rounded-lg font-semibold transition ${
                                selectedPeriod === "maand"
                                    ? "bg-blue-500 text-white shadow-md"
                                    : "bg-white text-slate-700 border border-gray-300 hover:bg-gray-50"
                            }`}
                        >
                            Deze maand
                        </button>
                        <button
                            onClick={() => {
                                setSelectedPeriod("custom");
                                setShowCustomDatePicker(true);
                            }}
                            className={`px-4 py-2.5 min-h-[44px] text-sm rounded-lg font-semibold transition ${
                                selectedPeriod === "custom"
                                    ? "bg-blue-500 text-white shadow-md"
                                    : "bg-white text-slate-700 border border-gray-300 hover:bg-gray-50"
                            }`}
                        >
                            Aangepaste periode
                        </button>
                        <button
                            onClick={() => setSelectedPeriod("alles")}
                            className={`px-4 py-2.5 min-h-[44px] text-sm rounded-lg font-semibold transition ${
                                selectedPeriod === "alles"
                                    ? "bg-blue-500 text-white shadow-md"
                                    : "bg-white text-slate-700 border border-gray-300 hover:bg-gray-50"
                            }`}
                        >
                            Alles
                        </button>
                    </div>

                    {/* Custom date picker */}
                    {showCustomDatePicker && selectedPeriod === "custom" && (
                        <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 p-4 mb-6 shadow-sm">
                            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:gap-4 sm:items-end">
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Van</label>
                                    <input
                                        type="date"
                                        value={formatDateForInput(customDateRange.start)}
                                        onChange={(e) => setCustomDateRange(prev => ({
                                            ...prev,
                                            start: parseDateLocal(e.target.value)
                                        }))}
                                        className="w-full sm:w-auto min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 text-slate-900"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Tot</label>
                                    <input
                                        type="date"
                                        value={formatDateForInput(customDateRange.end)}
                                        onChange={(e) => setCustomDateRange(prev => ({
                                            ...prev,
                                            end: parseDateLocal(e.target.value)
                                        }))}
                                        className="w-full sm:w-auto min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 text-slate-900"
                                    />
                                </div>
                                <div className="flex gap-3">
                                    <button
                                        onClick={() => loadData()}
                                        className="flex-1 sm:flex-none px-4 py-2.5 min-h-[44px] rounded-lg bg-blue-500 text-white font-semibold hover:brightness-110 active:scale-95 transition"
                                    >
                                        Toepassen
                                    </button>
                                    <button
                                        onClick={() => setShowCustomDatePicker(false)}
                                        className="flex-1 sm:flex-none px-4 py-2.5 min-h-[44px] rounded-lg border border-gray-300 text-slate-700 font-semibold hover:bg-gray-50 active:bg-gray-100 transition"
                                    >
                                        Verbergen
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Statistieken */}
                    <div className={`grid grid-cols-2 gap-3 sm:gap-4 mb-6 ${alleenWinkel ? "md:grid-cols-3 lg:grid-cols-5" : "md:grid-cols-3 lg:grid-cols-6"}`}>
                        {alleenWinkel && (
                            <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 shadow-sm p-3 sm:p-4">
                                <div className="text-xs sm:text-sm text-blue-600 mb-1">Omzet winkel</div>
                                <div className="text-2xl font-bold text-slate-900">{euro(totals.winkel)}</div>
                            </div>
                        )}
                        <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 shadow-sm p-3 sm:p-4">
                            <div className="text-xs sm:text-sm text-slate-600 mb-1">Totaal transacties</div>
                            <div className="text-2xl font-bold text-slate-900">{stats.totaalTransacties}</div>
                        </div>
                        <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 shadow-sm p-3 sm:p-4">
                            <div className="text-xs sm:text-sm text-slate-600 mb-1">Gemiddelde bon</div>
                            <div className="text-2xl font-bold text-slate-900">{euro(stats.gemiddeldeBon)}</div>
                        </div>
                        <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 shadow-sm p-3 sm:p-4">
                            <div className="text-xs sm:text-sm text-slate-600 mb-1">Hoogste bon</div>
                            <div className="text-2xl font-bold text-green-600">{euro(stats.hoogsteBon)}</div>
                        </div>
                        <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 shadow-sm p-3 sm:p-4">
                            <div className="text-xs sm:text-sm text-slate-600 mb-1">Laagste bon</div>
                            <div className="text-2xl font-bold text-slate-900">{euro(stats.laagsteBon)}</div>
                        </div>
                        {!alleenWinkel && (
                            <>
                                <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 shadow-sm p-3 sm:p-4">
                                    <div className="text-xs sm:text-sm text-slate-600 mb-1">Gem. inkoop</div>
                                    <div className="text-2xl font-bold text-red-600">{euro(stats.gemiddeldeInkoop)}</div>
                                </div>
                                <div className="bg-white/90 backdrop-blur-sm rounded-lg border border-gray-200 shadow-sm p-3 sm:p-4">
                                    <div className="text-xs sm:text-sm text-slate-600 mb-1">Winstmarge</div>
                                    <div className={`text-2xl font-bold ${winstColor}`}>{stats.winstMarge.toLocaleString("nl-NL", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</div>
                                </div>
                            </>
                        )}
                    </div>

                    {/* Totalen overzicht */}
                    {!alleenWinkel && (
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4 mb-8">
                        <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-gray-200 shadow-sm p-3 sm:p-4">
                            <div className="text-sm font-medium text-blue-600 mb-1">Winkelverkopen</div>
                            <div className="text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap text-slate-900">{euro(totals.winkel)}</div>
                            <div className="text-xs text-slate-500 mt-1">{dbCounts.winkelCount || receipts.winkel.length} transacties</div>
                        </div>


                        <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-gray-200 shadow-sm p-3 sm:p-4">
                            <div className="text-sm font-medium text-orange-600 mb-1">Bestellingen</div>
                            <div className="text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap text-slate-900">{euro(totals.bestelling)}</div>
                            <div className="text-xs text-slate-500 mt-1">{dbCounts.bestellingCount || receipts.bestelling.length} transacties</div>
                        </div>

                        <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-gray-200 shadow-sm p-3 sm:p-4">
                            <div className="text-sm font-medium text-green-600 mb-1">Bedrijfsverkopen</div>
                            <div className="text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap text-slate-900">{euro(totals.bedrijf)}</div>
                            <div className="text-xs text-slate-500 mt-1">{dbCounts.bedrijfCount || receipts.bedrijf.length} transacties</div>
                        </div>

                        <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-red-200 shadow-sm p-3 sm:p-4">
                            <div className="text-sm font-medium text-red-600 mb-1">Totaal inkoop</div>
                            <div className="text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap text-red-700">{euro(totals.totaalInkoop)}</div>
                            <div className="text-xs text-slate-500 mt-1">{dbCounts.inkoopCount || purchaseOrders.length} orders</div>
                        </div>

                        <div className={`rounded-xl shadow-sm p-3 sm:p-4 bg-white/90 backdrop-blur-sm border ${totals.winst >= 0 ? 'border-green-200' : 'border-red-200'}`}>
                            <div className="text-sm font-medium text-slate-600 mb-1">Bruto winst</div>
                            <div className={`text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap ${totals.winst >= 0 ? 'text-green-700' : 'text-red-700'}`}>{euro(totals.winst)}</div>
                            <div className="text-xs text-slate-500 mt-1">Verkoop - Inkoop</div>
                        </div>

                        <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-amber-200 shadow-sm p-3 sm:p-4">
                            <div className="text-sm font-medium text-amber-600 mb-1">BTW (9%)</div>
                            <div className="text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap text-amber-700">{euro(btwAfTeDragen)}</div>
                            <div className="text-xs text-slate-500 mt-1">af te dragen (schatting)</div>
                        </div>

                        <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-purple-200 shadow-sm p-3 sm:p-4">
                            <div className="text-sm font-medium text-purple-600 mb-1">Vaste kosten</div>
                            <div className="text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap text-purple-700">{euro(vasteKostenVoorPeriode)}</div>
                            <div className="text-xs text-slate-500 mt-1">{dagenInPeriode} dag{dagenInPeriode !== 1 ? 'en' : ''}</div>
                        </div>

                        <div className={`rounded-xl shadow-md p-3 sm:p-4 ${nettoWinst >= 0 ? 'bg-gradient-to-br from-green-500 to-emerald-600' : 'bg-gradient-to-br from-red-500 to-rose-600'}`}>
                            <div className="text-sm font-medium text-white/90 mb-1">Netto winst</div>
                            <div className="text-lg sm:text-xl lg:text-2xl font-bold tabular-nums whitespace-nowrap text-white">{euro(nettoWinst)}</div>
                            <div className="text-xs text-white/80 mt-1">
                                Bruto − BTW − Vaste kosten
                            </div>
                        </div>
                    </div>
                    )}
                </div>

                {/* Verkopen & Inkopen per type */}
                <div className="space-y-6">
                    <ReceiptsSection
                        title="Winkelverkopen"
                        receipts={receipts.winkel}
                        color="text-blue-700"
                        bgColor="bg-blue-50"
                        saleType="WINKEL"
                        isCollapsed={collapsedSections.winkel}
                        onToggle={() => toggleSection('winkel')}
                    />

                    {!alleenWinkel && (
                    <>

                    <ReceiptsSection
                        title="Bestellingen"
                        receipts={receipts.bestelling}
                        color="text-orange-700"
                        bgColor="bg-orange-50"
                        saleType="BESTELLING"
                        isCollapsed={collapsedSections.bestelling}
                        onToggle={() => toggleSection('bestelling')}
                    />

                    <ReceiptsSection
                        title="Bedrijfsverkopen"
                        receipts={receipts.bedrijf}
                        color="text-green-700"
                        bgColor="bg-green-50"
                        saleType="BEDRIJF"
                        isCollapsed={collapsedSections.bedrijf}
                        onToggle={() => toggleSection('bedrijf')}
                    />

                    <PurchasesSection />

                    {/* Vaste kosten (beheer op aparte pagina, datum-correct) */}
                    <div className="bg-white/90 backdrop-blur-sm rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                        <div className="bg-purple-50 px-4 sm:px-6 py-4 border-b border-gray-200">
                            <div className="flex justify-between items-center gap-3">
                                <h2 className="text-lg sm:text-xl font-bold text-purple-700">Vaste kosten</h2>
                                <a
                                    href="/kosten"
                                    className="px-4 py-2.5 min-h-[44px] flex items-center rounded-lg bg-purple-500 text-white font-semibold hover:brightness-110 active:scale-95 transition whitespace-nowrap"
                                >
                                    Kosten beheren →
                                </a>
                            </div>
                        </div>

                        <div className="p-4 sm:p-6">
                            <p className="text-sm text-slate-500 mb-4 italic">
                                Kosten voor de gekozen periode ({dagenInPeriode} dag{dagenInPeriode !== 1 ? 'en' : ''}). Bedragen worden per periode/week bijgehouden, dus wijzigingen werken niet met terugwerkende kracht.
                            </p>

                            {vasteKosten.filter(k => Number(k.bedrag) > 0).length === 0 ? (
                                <p className="text-slate-500 text-sm text-center py-6">
                                    Geen kosten voor deze periode. <a href="/kosten" className="text-purple-600 underline">Kosten instellen</a>.
                                </p>
                            ) : (
                                <div className="space-y-2">
                                    {vasteKosten
                                        .filter(k => Number(k.bedrag) > 0)
                                        .sort((a, b) => Number(b.bedrag) - Number(a.bedrag))
                                        .map((k) => (
                                            <div key={k.kostenpost_id} className="flex justify-between items-center py-2 border-b border-gray-100 last:border-0">
                                                <div className="text-slate-700">
                                                    {k.naam}
                                                    {k.type === 'variabel' && (
                                                        <span className="ml-2 text-xs text-purple-600 bg-purple-50 px-2 py-0.5 rounded">variabel</span>
                                                    )}
                                                </div>
                                                <div className="font-semibold text-slate-900">{euro(Number(k.bedrag))}</div>
                                            </div>
                                        ))}
                                </div>
                            )}

                            <div className="mt-4 pt-4 border-t border-gray-200 flex justify-between items-center">
                                <div className="font-bold text-slate-900">Totaal deze periode</div>
                                <div className="text-xl font-bold text-purple-700">{euro(vasteKostenVoorPeriode)}</div>
                            </div>
                        </div>
                    </div>
                    </>
                    )}
                </div>
            </div>
        </div>
    );
}