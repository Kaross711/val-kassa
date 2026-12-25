"use client";

import { useEffect, useState, useMemo } from "react";
import { supabase, deleteRowById, updateRowById } from "@/lib/supabase";

// ---------- Types ----------
type Product = {
    id: string;
    name: string;
    unit: "STUK" | "KILO";
};

type PurchaseItem = {
    product_id: string;
    product_name: string;
    quantity: number;        // aantal dozen/pakken op pakbon
    units_per_box: number;   // stuks per pak
    actual_quantity: number; // totaal stuks = quantity * units_per_box
    matched: boolean;
    confidence: "high" | "low"; // nieuw: confidence level
};

type UnmatchedItem = {
    scanned_name: string;
    quantity: number;
    suggestions: Product[];
};

type PurchaseOrder = {
    id: string;
    created_at: string;
    supplier: string | null;
    total_amount: number;
    note: string | null;
};

type Period = "vandaag" | "week" | "maand" | "custom" | "alles";

// Datum (YYYY-MM-DD) parsen als lokale tijd (niet UTC)
function parseDateLocal(dateString: string): Date {
    const [year, month, day] = dateString.split("-").map(Number);
    return new Date(year, month - 1, day);
}

// Date object naar YYYY-MM-DD voor <input type="date">
function formatDateForInput(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

// Date naar ISO string met lokale tijd (voorkomt timezone shift)
function toLocalISOString(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    const seconds = String(date.getSeconds()).padStart(2, "0");
    const ms = String(date.getMilliseconds()).padStart(3, "0");
    return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${ms}`;
}

// Gekozen dag (YYYY-MM-DD) omzetten naar een tijdstip om op te slaan. Voor
// vandaag houden we de echte klok aan, voor een eerdere dag pakken we het
// midden van de dag zodat de pakbon niet door tijdzoneverschil op de dag
// ervoor of erna belandt.
function timestampVoorDatum(datum: string): string {
    const vandaag = formatDateForInput(new Date());
    if (datum === vandaag) return toLocalISOString(new Date());
    return `${datum}T12:00:00.000`;
}

type PurchaseOrderItem = {
    product_name: string;
    quantity: number;
    units_per_box: number;
    actual_quantity: number;
};

// Extra types om 'any' te vermijden bij Supabase responses
type OrderItemRow = {
    quantity: number;
    units_per_box: number;
    actual_quantity: number;
    products: { name: string } | null;
};

type ScannedItem = {
    product_name: string;
    quantity: number;
    confidence: number; // 0-1 score van AI
};

export default function InkoopPage() {
    // ---------- State ----------
    const [products, setProducts] = useState<Product[]>([]);
    const [items, setItems] = useState<PurchaseItem[]>([]);
    const [unmatchedItems, setUnmatchedItems] = useState<UnmatchedItem[]>([]);
    const [supplier, setSupplier] = useState("");
    const [purchaseNote, setPurchaseNote] = useState(""); // omschrijving: waarvoor is deze inkoop
    // Datum van de inkoop zelf: standaard vandaag, maar aanpasbaar zodat een
    // pakbon van een eerdere dag ook op die dag in de overzichten terechtkomt.
    const [purchaseDate, setPurchaseDate] = useState<string>(formatDateForInput(new Date()));
    const [totalAmount, setTotalAmount] = useState<number>(0); // handmatig invoeren
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notification, setNotification] = useState<string | null>(null);

    const [orders, setOrders] = useState<PurchaseOrder[]>([]);
    const [loadingOrders, setLoadingOrders] = useState(false);
    // Overzicht: per inkoop uitklapbare details (items), gecachet per order-id
    const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
    const [orderItemsCache, setOrderItemsCache] = useState<Record<string, PurchaseOrderItem[]>>({});
    // Datum van de uitgeklapte pakbon, om die achteraf te kunnen corrigeren
    const [editDate, setEditDate] = useState<string>("");
    const [savingDate, setSavingDate] = useState(false);
    const [editSupplier, setEditSupplier] = useState<string>("");
    const [savingSupplier, setSavingSupplier] = useState(false);
    // Vaste leveranciers, zodat dezelfde naam niet steeds anders getypt wordt
    const [vasteLeveranciers, setVasteLeveranciers] = useState<string[]>([]);
    const [loadingOrderItems, setLoadingOrderItems] = useState<Record<string, boolean>>({});

    // Filter op periode voor het inkoop-overzicht
    const [period, setPeriod] = useState<Period>("maand");
    const [customStart, setCustomStart] = useState<Date>(new Date());
    const [customEnd, setCustomEnd] = useState<Date>(new Date());

    const [processing, setProcessing] = useState(false);
    const [uploadedImage, setUploadedImage] = useState<string | null>(null);

    // Handmatig toevoegen form
    const [manualSearch, setManualSearch] = useState("");
    const [manualProductId, setManualProductId] = useState<string>("");
    const [manualQty, setManualQty] = useState<number>(1);
    const [manualUPB, setManualUPB] = useState<number>(1);

    // ---------- Effects ----------
    useEffect(() => {
        loadProducts();
        loadLeveranciers();
    }, []);

    // Herlaad het overzicht zodra de periode-filter verandert
    useEffect(() => {
        loadOrders();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [period, customStart, customEnd]);

    useEffect(() => {
        if (notification) {
            const timer = setTimeout(() => setNotification(null), 3000);
            return () => clearTimeout(timer);
        }
    }, [notification]);

    // ---------- Periode -> datumrange ----------
    function getDateRange(): { startDate: string; endDate: string } {
        const now = new Date();
        const endOfToday = new Date(now);
        endOfToday.setHours(23, 59, 59, 999);

        if (period === "vandaag") {
            const today = new Date(now);
            today.setHours(0, 0, 0, 0);
            return { startDate: toLocalISOString(today), endDate: toLocalISOString(endOfToday) };
        }
        if (period === "week") {
            const today = new Date(now);
            const dayOfWeek = today.getDay(); // 0 = zondag
            const daysToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
            const monday = new Date(today);
            monday.setDate(today.getDate() - daysToMonday);
            monday.setHours(0, 0, 0, 0);
            return { startDate: toLocalISOString(monday), endDate: toLocalISOString(endOfToday) };
        }
        if (period === "maand") {
            const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
            return { startDate: toLocalISOString(firstOfMonth), endDate: toLocalISOString(endOfToday) };
        }
        if (period === "custom") {
            const start = new Date(customStart);
            start.setHours(0, 0, 0, 0);
            const end = new Date(customEnd);
            end.setHours(23, 59, 59, 999);
            return { startDate: toLocalISOString(start), endDate: toLocalISOString(end) };
        }
        // alles
        return { startDate: "2020-01-01T00:00:00.000", endDate: "2099-12-31T23:59:59.999" };
    }

    // ---------- Data loading ----------
    async function loadProducts() {
        const { data, error } = await supabase
            .from("products")
            .select("id,name,unit")
            .eq("is_active", true)
            .order("name");

        if (error) {
            console.error("Fout bij laden producten:", error);
            setError(error.message);
        } else {
            setProducts((data ?? []) as Product[]);
        }
    }

    async function loadLeveranciers() {
        const { data, error } = await supabase.rpc("leveranciers_lijst");
        // Alleen een invulhulp: zonder de knoppen kun je de naam nog gewoon typen.
        if (error) console.error("Fout bij laden leveranciers:", error);
        else setVasteLeveranciers((data ?? []).map((l: { leverancier: string }) => l.leverancier));
    }

    async function loadOrders() {
        setLoadingOrders(true);
        const { startDate, endDate } = getDateRange();

        const { data, error } = await supabase
            .from("purchase_orders")
            .select("id,created_at,supplier,total_amount,note")
            .gte("created_at", startDate)
            .lte("created_at", endDate)
            .order("created_at", { ascending: false })
            .limit(1000);

        if (error) {
            console.error("Fout bij laden pakbonnen:", error);
            setError(error.message);
        } else {
            setOrders((data ?? []) as PurchaseOrder[]);
        }
        setLoadingOrders(false);
    }

    // Items van een inkoop lazy laden + cachen
    async function loadOrderItems(orderId: string) {
        if (orderItemsCache[orderId]) return;
        setLoadingOrderItems((prev) => ({ ...prev, [orderId]: true }));

        const { data, error } = await supabase
            .from("purchase_order_items")
            .select(`
        quantity,
        units_per_box,
        actual_quantity,
        products (name)
      `)
            .eq("purchase_order_id", orderId)
            .returns<OrderItemRow[]>();

        if (error) {
            console.error("Fout bij laden pakbon details:", error);
            setError(error.message);
        } else {
            const rows: OrderItemRow[] = data ?? [];
            const formattedItems = rows.map((item) => ({
                product_name: item.products?.name || "Onbekend",
                quantity: item.quantity,
                units_per_box: item.units_per_box,
                actual_quantity: item.actual_quantity,
            }));
            setOrderItemsCache((prev) => ({ ...prev, [orderId]: formattedItems }));
        }
        setLoadingOrderItems((prev) => ({ ...prev, [orderId]: false }));
    }

    function toggleOrder(orderId: string) {
        if (expandedOrderId === orderId) {
            setExpandedOrderId(null);
        } else {
            setExpandedOrderId(orderId);
            const order = orders.find((o) => o.id === orderId);
            setEditDate(order ? formatDateForInput(new Date(order.created_at)) : "");
            setEditSupplier(order?.supplier ?? "");
            loadOrderItems(orderId);
        }
    }

    // Datum van een al opgeslagen pakbon corrigeren
    async function updateOrderDate(orderId: string) {
        if (!editDate) return;
        setSavingDate(true);
        setError(null);
        try {
            await updateRowById(
                "purchase_orders",
                orderId,
                { created_at: timestampVoorDatum(editDate) },
                "De datum"
            );
            // Door de nieuwe datum kan de pakbon buiten het gekozen periodefilter
            // vallen en dus uit de lijst verdwijnen. Dat is geen verdwijntruc, dus
            // zeggen we het erbij.
            const { startDate, endDate } = getDateRange();
            const nieuweTijd = timestampVoorDatum(editDate);
            setNotification(
                nieuweTijd < startDate || nieuweTijd > endDate
                    ? "Datum aangepast — deze pakbon valt nu buiten het gekozen filter"
                    : "Datum aangepast"
            );
            await loadOrders();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Onbekende fout");
        }
        setSavingDate(false);
    }

    async function updateOrderSupplier(orderId: string) {
        setSavingSupplier(true);
        setError(null);
        try {
            await updateRowById(
                "purchase_orders",
                orderId,
                { supplier: editSupplier.trim() || null },
                "De leverancier"
            );
            setNotification("Leverancier aangepast");
            await loadOrders();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Onbekende fout");
        }
        setSavingSupplier(false);
    }

    async function deleteOrder(orderId: string) {
        const confirmed = window.confirm(
            "Weet je zeker dat je deze pakbon wilt verwijderen? Dit kan NIET ongedaan worden gemaakt!"
        );
        if (!confirmed) return;

        try {
            await deleteRowById("purchase_orders", orderId, "De pakbon");

            setNotification("Pakbon succesvol verwijderd");
            setExpandedOrderId(null);
            loadOrders();
        } catch (err: unknown) {
            if (err instanceof Error) {
                setError(err.message);
            } else {
                setError("Onbekende fout");
            }
        }
    }

    // ---------- Image scanning ----------
    function readFileAsDataURL(file: File): Promise<string> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = () => reject(new Error("Kon de foto niet lezen."));
            reader.readAsDataURL(file);
        });
    }

    // Telefoonfoto's zijn 3-8MB; verkleinen vóór upload scheelt veel tijd op mobiel internet
    function compressImage(dataUrl: string, maxDim = 1600, quality = 0.8): Promise<string> {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
                if (scale === 1 && dataUrl.length < 1_000_000) {
                    resolve(dataUrl);
                    return;
                }
                const canvas = document.createElement("canvas");
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    resolve(dataUrl);
                    return;
                }
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL("image/jpeg", quality));
            };
            img.onerror = () => reject(new Error("Kon de foto niet verwerken."));
            img.src = dataUrl;
        });
    }

    async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        // reset zodat dezelfde foto opnieuw kiezen ook een change-event geeft
        e.target.value = "";
        if (!file) return;

        setProcessing(true);
        setError(null);

        try {
            const raw = await readFileAsDataURL(file);
            const base64 = await compressImage(raw);
            setUploadedImage(base64);

            // OCR draait server-side zodat de OpenAI key niet in de browser belandt
            const res = await fetch("/api/ocr", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ image: base64 }),
            });

            const data = await res.json().catch(() => null);
            if (!res.ok || !data) {
                throw new Error(data?.error || "Foto-analyse mislukt. Probeer het opnieuw of voer handmatig in.");
            }

            const scannedItems: ScannedItem[] = data.items || [];
            const scannedTotal = data.total_amount || 0;

            // Zet totaal bedrag
            setTotalAmount(scannedTotal);

            // Match producten
            const matched: PurchaseItem[] = [];
            const unmatched: UnmatchedItem[] = [];

            for (const scanned of scannedItems) {
                const bestMatch = findBestMatch(scanned.product_name);

                if (bestMatch && scanned.confidence >= 0.7) {
                    // Hoge confidence - automatisch matchen
                    matched.push({
                        product_id: bestMatch.id,
                        product_name: bestMatch.name,
                        quantity: scanned.quantity,
                        units_per_box: 1,
                        actual_quantity: scanned.quantity,
                        matched: true,
                        confidence: "high",
                    });
                } else {
                    // Lage confidence - gebruiker moet kiezen
                    const suggestions = findSimilarProducts(scanned.product_name, 5);
                    unmatched.push({
                        scanned_name: scanned.product_name,
                        quantity: scanned.quantity,
                        suggestions,
                    });
                }
            }

            setItems(matched);
            setUnmatchedItems(unmatched);
            setNotification(`${matched.length} producten herkend, ${unmatched.length} ter controle`);
        } catch (err: unknown) {
            if (err instanceof Error) {
                setError(err.message || "Fout bij verwerken foto");
            } else {
                setError("Fout bij verwerken foto");
            }
        } finally {
            setProcessing(false);
        }
    }

    // ---------- Product matching ----------
    function findBestMatch(scannedName: string): Product | null {
        const normalized = scannedName.toLowerCase().trim();

        // Exacte match
        let match = products.find((p) =>
            p.name.toLowerCase().trim() === normalized
        );
        if (match) return match;

        // Bevat match
        match = products.find((p) =>
            p.name.toLowerCase().includes(normalized) ||
            normalized.includes(p.name.toLowerCase())
        );
        if (match) return match;

        // Fuzzy match op eerste woord
        const firstWord = normalized.split(/\s+/)[0];
        match = products.find((p) =>
            p.name.toLowerCase().startsWith(firstWord) ||
            firstWord.startsWith(p.name.toLowerCase().split(/\s+/)[0])
        );

        return match || null;
    }

    function findSimilarProducts(scannedName: string, limit: number): Product[] {
        const normalized = scannedName.toLowerCase();

        const scored = products.map((p) => {
            const productName = p.name.toLowerCase();
            let score = 0;

            // Exacte match
            if (productName === normalized) score += 100;

            // Bevat elkaar
            if (productName.includes(normalized)) score += 50;
            if (normalized.includes(productName)) score += 50;

            // Eerste woord match
            const scanWords = normalized.split(/\s+/);
            const prodWords = productName.split(/\s+/);
            if (scanWords[0] === prodWords[0]) score += 30;

            // Levenshtein distance (simplified)
            const maxLen = Math.max(normalized.length, productName.length);
            const distance = levenshteinDistance(normalized, productName);
            score += Math.max(0, 20 - (distance / maxLen) * 20);

            return { product: p, score };
        });

        return scored
            .filter((s) => s.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map((s) => s.product);
    }

    function levenshteinDistance(a: string, b: string): number {
        const matrix: number[][] = [];

        for (let i = 0; i <= b.length; i++) {
            matrix[i] = [i];
        }

        for (let j = 0; j <= a.length; j++) {
            matrix[0][j] = j;
        }

        for (let i = 1; i <= b.length; i++) {
            for (let j = 1; j <= a.length; j++) {
                if (b.charAt(i - 1) === a.charAt(j - 1)) {
                    matrix[i][j] = matrix[i - 1][j - 1];
                } else {
                    matrix[i][j] = Math.min(
                        matrix[i - 1][j - 1] + 1,
                        matrix[i][j - 1] + 1,
                        matrix[i - 1][j] + 1
                    );
                }
            }
        }

        return matrix[b.length][a.length];
    }

    // ---------- Item management ----------
    function selectMatch(unmatchedIdx: number, product: Product) {
        const unmatched = unmatchedItems[unmatchedIdx];

        const newItem: PurchaseItem = {
            product_id: product.id,
            product_name: product.name,
            quantity: unmatched.quantity,
            units_per_box: 1,
            actual_quantity: unmatched.quantity,
            matched: true,
            confidence: "low", // Was onzeker, nu door gebruiker bevestigd
        };

        setItems([...items, newItem]);
        setUnmatchedItems(unmatchedItems.filter((_, i) => i !== unmatchedIdx));
        setNotification(`${product.name} toegevoegd`);
    }

    function skipUnmatched(idx: number) {
        setUnmatchedItems(unmatchedItems.filter((_, i) => i !== idx));
    }

    function updateUnitsPerBox(idx: number, value: number) {
        const updated = [...items];
        updated[idx].units_per_box = value;
        updated[idx].actual_quantity = updated[idx].quantity * value;
        setItems(updated);
    }

    function updateActualQuantity(idx: number, value: number) {
        const updated = [...items];
        updated[idx].actual_quantity = value;
        setItems(updated);
    }

    function removeItem(idx: number) {
        setItems(items.filter((_, i) => i !== idx));
    }

    // Handmatig product toevoegen
    function addManualProduct() {
        if (!manualProductId) {
            setError("Selecteer een product");
            return;
        }

        const product = products.find((p) => p.id === manualProductId);
        if (!product) return;

        const actualQty = manualQty * manualUPB;

        const newItem: PurchaseItem = {
            product_id: product.id,
            product_name: product.name,
            quantity: manualQty,
            units_per_box: manualUPB,
            actual_quantity: actualQty,
            matched: true,
            confidence: "high",
        };

        setItems([...items, newItem]);
        setManualProductId("");
        setManualQty(1);
        setManualUPB(1);
        setManualSearch("");
        setNotification(`${product.name} handmatig toegevoegd`);
    }

    // ---------- Save ----------
    async function savePurchaseOrder() {
        if (items.length === 0) {
            setError("Voeg minimaal 1 product toe");
            return;
        }

        if (totalAmount <= 0) {
            setError("Voer een totaalbedrag in");
            return;
        }

        setSaving(true);
        setError(null);

        try {
            // Maak purchase order
            const { data: orderData, error: orderError } = await supabase
                .from("purchase_orders")
                .insert({
                    supplier: supplier.trim() || null,
                    total_amount: totalAmount,
                    note: purchaseNote.trim() || null,
                    created_at: timestampVoorDatum(purchaseDate),
                })
                .select("id")
                .single<{ id: string }>();

            if (orderError) throw orderError;
            if (!orderData) throw new Error("Geen order aangemaakt");

            const orderId: string = orderData.id;

            // Voeg items toe (zet unit_price & line_total default op 0 om NOT NULL te respecteren)
            const orderItems = items.map((item) => ({
                purchase_order_id: orderId,
                product_id: item.product_id,
                quantity: item.quantity,
                units_per_box: item.units_per_box,
                actual_quantity: item.actual_quantity,
                unit_price: 0,   // <- belangrijk ivm NOT NULL constraint
                line_total: 0,   // optioneel: hier ook 0 bewaren
            }));

            const { error: itemsError } = await supabase
                .from("purchase_order_items")
                .insert(orderItems);

            if (itemsError) throw itemsError;

            setNotification("Pakbon succesvol opgeslagen!");

            // Reset form
            setItems([]);
            setUnmatchedItems([]);
            setSupplier("");
            setPurchaseNote("");
            setTotalAmount(0);
            setPurchaseDate(formatDateForInput(new Date()));
            setUploadedImage(null);

            loadOrders();
            loadProducts();
        } catch (err: unknown) {
            if (err instanceof Error) {
                setError(err.message);
            } else {
                setError("Onbekende fout");
            }
        } finally {
            setSaving(false);
        }
    }

    // ---------- Computed ----------
    const filteredProducts = useMemo(() => {
        if (!manualSearch) return products;
        const search = manualSearch.toLowerCase();
        return products.filter((p) => p.name.toLowerCase().includes(search));
    }, [products, manualSearch]);

    // Totaal van alle inkopen in de geselecteerde periode
    const totalPurchasesAmount = useMemo(
        () => orders.reduce((sum, o) => sum + (o.total_amount || 0), 0),
        [orders]
    );

    const periodLabels: Record<Period, string> = {
        vandaag: "Vandaag",
        week: "Deze week",
        maand: "Deze maand",
        custom: "Aangepast",
        alles: "Alles",
    };

    function formatOrderDate(dateString: string) {
        const date = new Date(dateString);
        return date.toLocaleDateString("nl-NL", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        });
    }

    return (
        <div className="min-h-screen bg-gradient-to-br from-green-50 via-orange-50 to-red-50 p-4 md:p-6">
            <div className="mx-auto max-w-6xl space-y-6">
                {/* Header */}
                <div className="flex items-center justify-between">
                    <h1 className="text-3xl font-bold text-slate-900">Inkoop</h1>
                </div>

                {/* Notifications */}
                {error && (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                        <p className="text-red-800 font-medium">{error}</p>
                    </div>
                )}
                {notification && (
                    <div className="rounded-xl border border-green-200 bg-green-50 p-4">
                        <p className="text-green-800 font-medium">{notification}</p>
                    </div>
                )}

                {/* Upload sectie */}
                <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
                    <h2 className="text-xl font-semibold text-slate-900 mb-4">Pakbon scannen</h2>

                    <div className="border-2 border-dashed border-gray-300 rounded-xl p-6 text-center">
                        {processing ? (
                            <div className="text-slate-600 py-4">
                                <div className="animate-spin inline-block w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full mb-2"></div>
                                <p>Pakbon analyseren… dit kan even duren</p>
                            </div>
                        ) : (
                            <>
                                {uploadedImage ? (
                                    <p className="text-green-600 font-medium mb-3">✓ Pakbon geüpload — maak een nieuwe foto om te vervangen</p>
                                ) : (
                                    <p className="text-sm text-slate-600 mb-3">De AI herkent automatisch producten en bedragen</p>
                                )}
                                <div className="flex flex-col sm:flex-row gap-3 justify-center">
                                    <label className="cursor-pointer flex-1 sm:flex-none sm:min-w-[200px] px-4 py-3 min-h-[48px] rounded-xl bg-green-500 text-white font-semibold hover:bg-green-600 active:scale-95 transition shadow-md flex items-center justify-center">
                                        📸 Maak foto
                                        <input
                                            type="file"
                                            accept="image/*"
                                            capture="environment"
                                            onChange={handleImageUpload}
                                            className="hidden"
                                            disabled={processing}
                                        />
                                    </label>
                                    <label className="cursor-pointer flex-1 sm:flex-none sm:min-w-[200px] px-4 py-3 min-h-[48px] rounded-xl border border-gray-300 text-slate-700 font-semibold hover:bg-gray-50 active:bg-gray-100 transition flex items-center justify-center">
                                        🖼️ Kies uit galerij
                                        <input
                                            type="file"
                                            accept="image/*"
                                            onChange={handleImageUpload}
                                            className="hidden"
                                            disabled={processing}
                                        />
                                    </label>
                                </div>
                            </>
                        )}
                    </div>

                    {uploadedImage && (
                        <div className="mt-4 relative inline-block w-full">
                            <img src={uploadedImage} alt="Pakbon" className="max-w-full max-h-64 mx-auto rounded-lg border border-gray-200" />
                            <button
                                onClick={() => setUploadedImage(null)}
                                className="absolute top-2 right-2 min-w-[44px] min-h-[44px] rounded-full bg-slate-800/80 text-white font-bold hover:bg-slate-700 active:scale-95 transition"
                                aria-label="Foto verwijderen"
                            >
                                ✕
                            </button>
                        </div>
                    )}
                </div>

                {/* Handmatig product toevoegen */}
                <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
                    <h2 className="text-xl font-semibold text-slate-900 mb-4">Handmatig product toevoegen</h2>

                    <div className="grid md:grid-cols-5 gap-4">
                        <div className="md:col-span-2">
                            <label className="block text-sm font-medium text-slate-700 mb-1">Zoek product</label>
                            <input
                                type="text"
                                inputMode="search"
                                value={manualSearch}
                                onChange={(e) => {
                                    setManualSearch(e.target.value);
                                    setManualProductId("");
                                }}
                                placeholder="Type om te zoeken..."
                                className="w-full min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 bg-white text-slate-900 placeholder:text-slate-400"
                            />
                            {manualSearch && !manualProductId && filteredProducts.length > 0 && (
                                <div className="mt-2 max-h-56 overflow-y-auto border border-gray-200 rounded-lg">
                                    {filteredProducts.slice(0, 10).map((p) => (
                                        <button
                                            key={p.id}
                                            onClick={() => {
                                                setManualProductId(p.id);
                                                setManualSearch(p.name);
                                            }}
                                            className="w-full text-left px-3 py-3 min-h-[48px] hover:bg-green-50 active:bg-green-100 text-sm border-b border-gray-100 last:border-b-0 transition"
                                        >
                                            <div className="font-medium text-slate-900">{p.name}</div>
                                            <div className="text-xs text-slate-500">{p.unit}</div>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">Aantal (pakbon)</label>
                            <input
                                type="number"
                                inputMode="numeric"
                                min="1"
                                step="1"
                                value={manualQty}
                                onChange={(e) => setManualQty(Number(e.target.value))}
                                className="w-full min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 bg-white text-slate-900"
                            />
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">Stuks per pak</label>
                            <input
                                type="number"
                                inputMode="numeric"
                                min="1"
                                step="1"
                                value={manualUPB}
                                onChange={(e) => setManualUPB(Number(e.target.value))}
                                className="w-full min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 bg-white text-slate-900"
                            />
                        </div>

                        <div className="flex items-end">
                            <button
                                onClick={addManualProduct}
                                disabled={!manualProductId}
                                className="w-full py-2.5 min-h-[44px] rounded-lg bg-green-500 text-white font-medium disabled:opacity-50 disabled:cursor-not-allowed hover:bg-green-600 active:scale-95 transition"
                            >
                                Toevoegen
                            </button>
                        </div>
                    </div>
                </div>

                {/* Onzekere matches ter controle */}
                {unmatchedItems.length > 0 && (
                    <div className="rounded-2xl border border-orange-200 bg-orange-50 p-6 shadow-sm">
                        <h2 className="text-xl font-semibold text-orange-900 mb-2">⚠️ Producten ter controle ({unmatchedItems.length})</h2>
                        <p className="text-sm text-orange-700 mb-4">De AI was onzeker over deze producten. Selecteer het juiste product of sla over.</p>

                        <div className="space-y-4">
                            {unmatchedItems.map((unmatched, idx) => (
                                <div key={idx} className="rounded-xl border border-orange-300 bg-white p-4">
                                    <div className="flex items-center justify-between mb-3">
                                        <div>
                                            <div className="font-semibold text-slate-900 text-lg">{unmatched.scanned_name}</div>
                                            <div className="text-sm text-slate-600">Aantal: {unmatched.quantity}</div>
                                        </div>
                                        <button onClick={() => skipUnmatched(idx)} className="shrink-0 px-3 py-2 min-h-[44px] rounded-lg border border-gray-300 text-sm text-slate-600 hover:bg-gray-50 active:bg-gray-100 font-medium transition">Overslaan</button>
                                    </div>
                                    {unmatched.suggestions.length > 0 ? (
                                        <>
                                            <div className="text-sm font-medium text-slate-700 mb-2">Selecteer het juiste product:</div>
                                            <div className="grid gap-2">
                                                {unmatched.suggestions.map((suggestion) => (
                                                    <button key={suggestion.id} onClick={() => selectMatch(idx, suggestion)} className="text-left px-3 py-3 min-h-[48px] rounded-lg border border-gray-200 bg-green-50/50 hover:border-green-400 hover:bg-green-50 active:bg-green-100 transition">
                                                        <div className="font-medium text-slate-900">{suggestion.name}</div>
                                                        <div className="text-xs text-slate-500">{suggestion.unit === "KILO" ? "Per kilo" : "Per stuk"}</div>
                                                    </button>
                                                ))}
                                            </div>
                                        </>
                                    ) : (
                                        <div className="text-sm text-slate-600 italic">Geen passende producten gevonden. Overslaan of handmatig toevoegen.</div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Gekoppelde items lijst */}
                {items.length > 0 && (
                    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm space-y-4">
                        <div className="flex items-center justify-between">
                            <h2 className="text-xl font-semibold text-slate-900">Producten op pakbon ({items.length})</h2>
                            <p className="text-sm text-slate-600">Pas aantallen aan indien nodig</p>
                        </div>

                        <div className="grid md:grid-cols-2 gap-4">
                            <div className="md:col-span-2">
                                <label className="block text-sm font-medium text-slate-700 mb-1">
                                    Datum van de inkoop
                                </label>
                                <input
                                    type="date"
                                    value={purchaseDate}
                                    onChange={(e) => setPurchaseDate(e.target.value)}
                                    className="w-full min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 bg-white text-slate-900"
                                />
                                <p className="mt-1 text-xs text-slate-500">
                                    Staat standaard op vandaag. Zet hem terug als je een pakbon van een eerdere dag invoert.
                                </p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">Leverancier (optioneel)</label>
                                <input type="text" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Kies hieronder of typ een naam" className="w-full min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 bg-white text-slate-900 placeholder:text-slate-400" />
                                {vasteLeveranciers.length > 0 && (
                                    <div className="mt-2 flex flex-wrap gap-2">
                                        {vasteLeveranciers.map((naam) => (
                                            <button
                                                key={naam}
                                                type="button"
                                                onClick={() => setSupplier(naam)}
                                                aria-pressed={supplier === naam}
                                                className={`px-3 min-h-[44px] rounded-lg border text-sm font-medium transition ${
                                                    supplier === naam
                                                        ? "bg-green-500 border-green-500 text-white"
                                                        : "bg-white border-gray-300 text-slate-700 hover:bg-gray-50"
                                                }`}
                                            >
                                                {naam}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-1">
                                    Totaalbedrag pakbon (€) <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    step="0.01"
                                    value={totalAmount}
                                    onChange={(e) => setTotalAmount(Number(e.target.value))}
                                    placeholder="123.45"
                                    className="w-full min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 bg-white text-slate-900 placeholder:text-slate-400 font-semibold text-lg"
                                />
                            </div>

                            <div className="md:col-span-2">
                                <label className="block text-sm font-medium text-slate-700 mb-1">
                                    Omschrijving / waarvoor (optioneel)
                                </label>
                                <input
                                    type="text"
                                    value={purchaseNote}
                                    onChange={(e) => setPurchaseNote(e.target.value)}
                                    placeholder="bijv. wekelijkse voorraad, speciale bestelling klant…"
                                    className="w-full border border-gray-300 rounded px-3 py-2 bg-white text-slate-900 placeholder:text-slate-400"
                                />
                            </div>
                        </div>

                        {/* Mobiel: cards, desktop: tabel */}
                        <div className="md:hidden space-y-3">
                            {items.map((item, idx) => (
                                <div key={idx} className="rounded-lg border border-gray-200 bg-white p-3 shadow-sm">
                                    <div className="flex items-start justify-between gap-2 mb-2">
                                        <div>
                                            <div className="font-semibold text-slate-900">{item.product_name}</div>
                                            {item.confidence === "high" ? (
                                                <span className="inline-flex items-center gap-1 text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full mt-1">✓ Zeker</span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1 text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded-full mt-1">⚠ Handmatig</span>
                                            )}
                                        </div>
                                        <button
                                            onClick={() => removeItem(idx)}
                                            className="shrink-0 min-w-[44px] min-h-[44px] rounded-lg text-lg text-red-600 hover:bg-red-50 active:bg-red-100 font-medium transition"
                                            aria-label={`${item.product_name} verwijderen`}
                                        >
                                            ✕
                                        </button>
                                    </div>
                                    <div className="grid grid-cols-3 gap-2 text-sm">
                                        <div>
                                            <div className="text-xs text-slate-500 mb-1">Aantal (pakbon)</div>
                                            <div className="py-2.5 text-slate-700 font-medium">{item.quantity}</div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-slate-500 mb-1">Stuks per pak</div>
                                            <input type="number" inputMode="numeric" min="1" step="1" value={item.units_per_box} onChange={(e) => updateUnitsPerBox(idx, Number(e.target.value))} className="w-full min-h-[44px] border border-gray-300 rounded-lg px-2 py-1 text-center bg-white text-slate-900" />
                                        </div>
                                        <div>
                                            <div className="text-xs text-slate-500 mb-1">Totaal stuks</div>
                                            <input type="number" inputMode="numeric" min="1" step="1" value={item.actual_quantity} onChange={(e) => updateActualQuantity(idx, Number(e.target.value))} className="w-full min-h-[44px] border border-gray-300 rounded-lg px-2 py-1 text-center bg-white text-slate-900 font-semibold" />
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                        <div className="hidden md:block rounded-lg border border-gray-200 overflow-x-auto">
                            <table className="min-w-full text-sm">
                                <thead className="bg-gray-50">
                                <tr>
                                    <th className="px-3 py-2 text-left text-slate-900 font-semibold">Product</th>
                                    <th className="px-3 py-2 text-left text-slate-900 font-semibold">Status</th>
                                    <th className="px-3 py-2 text-left text-slate-900 font-semibold">Aantal (pakbon)</th>
                                    <th className="px-3 py-2 text-left text-slate-900 font-semibold">Stuks per pak</th>
                                    <th className="px-3 py-2 text-left text-slate-900 font-semibold">Totaal stuks</th>
                                    <th className="px-3 py-2"></th>
                                </tr>
                                </thead>
                                <tbody>
                                {items.map((item, idx) => (
                                    <tr key={idx} className="border-t border-gray-200">
                                        <td className="px-3 py-2 text-slate-900 font-medium">{item.product_name}</td>
                                        <td className="px-3 py-2">
                                            {item.confidence === "high" ? (
                                                <span className="inline-flex items-center gap-1 text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full">
                            ✓ Zeker
                          </span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1 text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded-full">
                            ⚠ Handmatig
                          </span>
                                            )}
                                        </td>
                                        <td className="px-3 py-2 text-slate-700">{item.quantity}</td>
                                        <td className="px-3 py-2">
                                            <input type="number" inputMode="numeric" min="1" step="1" value={item.units_per_box} onChange={(e) => updateUnitsPerBox(idx, Number(e.target.value))} className="w-20 min-h-[44px] border border-gray-300 rounded px-2 py-1 bg-white text-slate-900" />
                                        </td>
                                        <td className="px-3 py-2">
                                            <input type="number" inputMode="numeric" min="1" step="1" value={item.actual_quantity} onChange={(e) => updateActualQuantity(idx, Number(e.target.value))} className="w-20 min-h-[44px] border border-gray-300 rounded px-2 py-1 bg-white text-slate-900 font-semibold" />
                                        </td>
                                        <td className="px-3 py-2">
                                            <button onClick={() => removeItem(idx)} className="min-w-[44px] min-h-[44px] rounded-lg text-base text-red-600 hover:bg-red-50 active:bg-red-100 font-medium transition" aria-label={`${item.product_name} verwijderen`}>✕</button>
                                        </td>
                                    </tr>
                                ))}
                                </tbody>
                            </table>
                        </div>

                        <div className="flex items-center justify-between pt-4 border-t border-gray-200">
                            <div className="text-lg">
                                <span className="text-slate-600">Totaalbedrag pakbon:</span>
                                <span className="ml-2 text-2xl font-bold text-slate-900">€ {totalAmount.toFixed(2)}</span>
                            </div>
                        </div>

                        <button onClick={savePurchaseOrder} disabled={saving || totalAmount <= 0} className="w-full py-3 rounded-xl bg-gradient-to-r from-green-400 via-orange-400 to-red-500 text-white font-semibold disabled:opacity-50 hover:brightness-110 transition shadow-md">
                            {saving ? "Opslaan…" : unmatchedItems.length > 0 ? `Opslaan (${unmatchedItems.length} nog ter controle)` : "Pakbon opslaan"}
                        </button>
                    </div>
                )}

                {/* Inkoop overzicht (alle inkopen, filterbaar) */}
                <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
                        <h2 className="text-xl font-semibold text-slate-900">Inkoop overzicht</h2>
                        <div className="text-right">
                            <div className="text-2xl font-bold text-red-700">€ {totalPurchasesAmount.toFixed(2)}</div>
                            <div className="text-sm text-slate-600">
                                {orders.length} inkoop{orders.length !== 1 ? "en" : ""} · {periodLabels[period]}
                            </div>
                        </div>
                    </div>

                    {/* Periode filter */}
                    <div className="flex flex-wrap gap-2 mb-4">
                        {(["vandaag", "week", "maand", "alles", "custom"] as Period[]).map((p) => (
                            <button
                                key={p}
                                onClick={() => setPeriod(p)}
                                className={`px-4 py-2.5 min-h-[44px] rounded-lg font-semibold transition text-sm ${
                                    period === p
                                        ? "bg-green-500 text-white shadow-md"
                                        : "bg-white text-slate-700 border border-gray-300 hover:bg-gray-50 active:bg-gray-100"
                                }`}
                            >
                                {p === "custom" ? "Aangepaste periode" : periodLabels[p]}
                            </button>
                        ))}
                    </div>

                    {/* Custom datumrange */}
                    {period === "custom" && (
                        <div className="bg-gray-50 rounded-lg border border-gray-200 p-4 mb-4">
                            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:gap-4 sm:items-end">
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Van</label>
                                    <input
                                        type="date"
                                        value={formatDateForInput(customStart)}
                                        onChange={(e) => setCustomStart(parseDateLocal(e.target.value))}
                                        className="w-full sm:w-auto min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 text-slate-900"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1">Tot</label>
                                    <input
                                        type="date"
                                        value={formatDateForInput(customEnd)}
                                        onChange={(e) => setCustomEnd(parseDateLocal(e.target.value))}
                                        className="w-full sm:w-auto min-h-[44px] border border-gray-300 rounded-lg px-3 py-2.5 text-slate-900"
                                    />
                                </div>
                            </div>
                        </div>
                    )}

                    <datalist id="vaste-leveranciers">
                        {vasteLeveranciers.map((naam) => (
                            <option key={naam} value={naam} />
                        ))}
                    </datalist>

                    {loadingOrders ? (
                        <p className="text-slate-500 text-sm text-center py-8">Laden…</p>
                    ) : orders.length === 0 ? (
                        <p className="text-slate-600 text-sm text-center py-8">Geen inkopen in deze periode.</p>
                    ) : (
                        <div className="space-y-3">
                            {orders.map((order) => {
                                const isExpanded = expandedOrderId === order.id;
                                const itemsForOrder = orderItemsCache[order.id] || [];
                                const isLoadingItems = loadingOrderItems[order.id];

                                return (
                                    <div
                                        key={order.id}
                                        className={`border rounded-lg overflow-hidden transition ${isExpanded ? "border-green-400 shadow-md" : "border-gray-200 hover:shadow-md"}`}
                                    >
                                        <button
                                            onClick={() => toggleOrder(order.id)}
                                            className="w-full text-left p-4 hover:bg-gray-50 transition"
                                        >
                                            <div className="flex items-start justify-between gap-3">
                                                <div className="min-w-0">
                                                    <div className="font-medium text-slate-900">
                                                        {formatOrderDate(order.created_at)}
                                                    </div>
                                                    {order.supplier && (
                                                        <div className="text-sm text-slate-700">
                                                            Leverancier: {order.supplier}
                                                        </div>
                                                    )}
                                                    {order.note && (
                                                        <div className="text-sm text-slate-600 italic mt-0.5">
                                                            {order.note}
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <div className="text-xl font-bold text-red-700">
                                                        € {order.total_amount.toFixed(2)}
                                                    </div>
                                                    <div className="text-xs text-green-600 mt-1">
                                                        {isExpanded ? "▼ Producten" : "▶ Producten"}
                                                    </div>
                                                </div>
                                            </div>
                                        </button>

                                        {isExpanded && (
                                            <div className="border-t border-gray-200 bg-gray-50 p-4">
                                                {isLoadingItems ? (
                                                    <div className="text-center py-4 text-slate-500">Laden…</div>
                                                ) : itemsForOrder.length === 0 ? (
                                                    <div className="text-center py-4 text-slate-500">Geen producten gevonden.</div>
                                                ) : (
                                                    <div className="rounded-lg border border-gray-200 overflow-hidden bg-white">
                                                        <table className="min-w-full text-sm">
                                                            <thead className="bg-gray-50">
                                                            <tr>
                                                                <th className="px-3 py-2 text-left text-slate-900 font-semibold">Product</th>
                                                                <th className="px-3 py-2 text-left text-slate-900 font-semibold">Aantal (pakbon)</th>
                                                                <th className="px-3 py-2 text-left text-slate-900 font-semibold">Stuks per pak</th>
                                                                <th className="px-3 py-2 text-left text-slate-900 font-semibold">Totaal stuks</th>
                                                            </tr>
                                                            </thead>
                                                            <tbody>
                                                            {itemsForOrder.map((item, idx) => (
                                                                <tr key={idx} className="border-t border-gray-200">
                                                                    <td className="px-3 py-2 text-slate-900 font-medium">{item.product_name}</td>
                                                                    <td className="px-3 py-2 text-slate-700">{item.quantity}</td>
                                                                    <td className="px-3 py-2 text-slate-700">{item.units_per_box}</td>
                                                                    <td className="px-3 py-2 text-slate-900 font-semibold">{item.actual_quantity}</td>
                                                                </tr>
                                                            ))}
                                                            </tbody>
                                                        </table>
                                                    </div>
                                                )}

                                                <div className="flex flex-wrap items-end justify-between gap-3 mt-3">
                                                    <div>
                                                        <label className="block text-xs font-medium text-slate-600 mb-1">
                                                            Datum van deze inkoop
                                                        </label>
                                                        <div className="flex items-center gap-2">
                                                            <input
                                                                type="date"
                                                                value={editDate}
                                                                onChange={(e) => setEditDate(e.target.value)}
                                                                className="min-h-[44px] border border-gray-300 rounded-lg px-3 py-2 bg-white text-slate-900 text-sm"
                                                            />
                                                            <button
                                                                onClick={() => updateOrderDate(order.id)}
                                                                disabled={
                                                                    savingDate ||
                                                                    !editDate ||
                                                                    editDate === formatDateForInput(new Date(order.created_at))
                                                                }
                                                                className="px-3 py-2 min-h-[44px] rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition text-sm font-medium"
                                                            >
                                                                {savingDate ? "Opslaan…" : "Datum opslaan"}
                                                            </button>
                                                        </div>
                                                    </div>

                                                    <div>
                                                        <label className="block text-xs font-medium text-slate-600 mb-1">
                                                            Leverancier
                                                        </label>
                                                        <div className="flex items-center gap-2">
                                                            <input
                                                                type="text"
                                                                list="vaste-leveranciers"
                                                                value={editSupplier}
                                                                onChange={(e) => setEditSupplier(e.target.value)}
                                                                placeholder="Niet ingevuld"
                                                                className="min-h-[44px] w-40 border border-gray-300 rounded-lg px-3 py-2 bg-white text-slate-900 text-sm placeholder:text-slate-400"
                                                            />
                                                            <button
                                                                onClick={() => updateOrderSupplier(order.id)}
                                                                disabled={savingSupplier || editSupplier.trim() === (order.supplier ?? "").trim()}
                                                                className="px-3 py-2 min-h-[44px] rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition text-sm font-medium"
                                                            >
                                                                {savingSupplier ? "Opslaan…" : "Opslaan"}
                                                            </button>
                                                        </div>
                                                    </div>

                                                    <button
                                                        onClick={() => deleteOrder(order.id)}
                                                        className="px-3 py-1.5 rounded border border-red-300 text-red-600 hover:bg-red-50 transition text-sm font-medium"
                                                    >
                                                        Verwijderen
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
