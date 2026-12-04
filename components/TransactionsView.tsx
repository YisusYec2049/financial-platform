"use client";

import { Fragment, useEffect, useState, useCallback, useRef } from "react";
import * as XLSX from "xlsx";
import { useSessionState } from "@/lib/useSessionState";
import { useReproceso } from "@/lib/useReproceso";
import { useDocumentHistory } from "@/lib/useDocumentHistory";
import DocumentHistoryHint from "@/components/DocumentHistoryHint";
import AvisoError from "@/components/AvisoError";
import { avisoDe, avisoUsuario, errorDeRespuesta, type Aviso } from "@/lib/aviso";
import { etiquetaCategoria } from "@/lib/apartados";
import "@/styles/rediseno/consolidado.css";

type TipoApartado = "matricula" | "cesantias" | "otros";

type Transaction = {
  id: string;
  registration_date: string;
  identification: string;
  payment_date: string;
  transaction_code_1: string;
  transaction_code_2: string;
  email: string;
  payment_method: string;
  program: string;
  phone: string;
  payment_amount: number;
  matching_key: string;
  incp: string;
  categoria: string;
  motivo: string | null;
  alerta_documento_repetido: boolean;
  alerta_posible_doble_cobro: boolean;
};


const PAGO_UNICO_THRESHOLD = 2_000_000;

/** El día en hora Colombia (la app puede correr en UTC), corrido `delta` días. */
function diaBogota(delta: number): string {
  const d = new Date(Date.now() + delta * 86_400_000);
  return d.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

export default function TransactionsView() {
  const [data, setData]                   = useState<Transaction[]>([]);
  const [total, setTotal]                 = useState(0);
  const [page, setPage]                   = useState(1);
  const [loading, setLoading]             = useState(false);
  const [search, setSearch]               = useSessionState("transactions.search", "");
  const [paymentMethod, setPaymentMethod] = useSessionState("transactions.paymentMethod", "");
  const [regFrom, setRegFrom]             = useSessionState("transactions.regFrom", "");
  const [regTo, setRegTo]                 = useSessionState("transactions.regTo", "");
  const [payFrom, setPayFrom]             = useSessionState("transactions.payFrom", "");
  const [payTo, setPayTo]                 = useSessionState("transactions.payTo", "");
  const [categoria, setCategoria]         = useSessionState("transactions.categoria", "");
  const [methods, setMethods]             = useState<{ label: string; value: string }[]>([]);
  const [lastUpdate, setLastUpdate]       = useState<Date | null>(null);
  const [fetchError, setFetchError]       = useState<Aviso | null>(null);
  // Lo que no es un error: "se descargaron las primeras 50.000 filas".
  const [fetchNota, setFetchNota]         = useState("");
  // Lo que abre animado, cierra animado (regla del lienzo): el `…Cierra` deja el
  // elemento montado los 300-400 ms de su salida.
  const [dlAbierto, setDlAbierto]         = useState(false);
  const [dlCierra, setDlCierra]           = useState(false);
  const [panelAbierto, setPanelAbierto]   = useState(false);
  const [panelCierra, setPanelCierra]     = useState(false);
  const [menuApartar, setMenuApartar]     = useState<string | null>(null);
  const [menuCierra, setMenuCierra]       = useState(false);
  const [editando, setEditando]           = useState<string | null>(null);
  // «Para revisar»: solo las filas con alerta de la página que se ve.
  const [soloRevisar, setSoloRevisar]     = useState(false);
  const [newRecords, setNewRecords]       = useState(false);
  const [docEdits, setDocEdits]           = useState<Record<string, string>>({});
  const [correoEdits, setCorreoEdits]     = useState<Record<string, string>>({});
  const [pagoUnicoChecked, setPagoUnicoChecked] = useState<Record<string, boolean>>({});
  const [rowSaving, setRowSaving]         = useState<string | null>(null);
  const [rowMessage, setRowMessage]       = useState<Record<string, string>>({});
  const [rowError, setRowError]           = useState<Record<string, Aviso | null>>({});
  const [removePatternOffer, setRemovePatternOffer] = useState<Record<string, string>>({});
  const [otrosPanelOpen, setOtrosPanelOpen]     = useState<Record<string, boolean>>({});
  const [otrosNota, setOtrosNota]               = useState<Record<string, string>>({});
  // El catálogo de motivos de "Otros". Se pide una vez al montar y se refresca
  // cuando alguien crea uno, para que aparezca en el desplegable y en el filtro
  // sin recargar la página.
  const [motivos, setMotivos]                   = useState<{ nombre: string; usos: number }[]>([]);
  const [motivoNuevo, setMotivoNuevo]           = useState<Record<string, boolean>>({});
  const dropdownRef                       = useRef<HTMLDivElement>(null);
  const searchTimeout                     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef                = useRef<AbortController | null>(null);
  const tableContainerRef                 = useRef<HTMLDivElement>(null);

  const { correcciones, cargarHistorial } = useDocumentHistory();

  const PAGE_SIZE = 100;

  const fetchMethods = useCallback(async () => {
    const res  = await fetch("/api/transactions/payment-methods");
    const raw: string[] = await res.json();

    // Agrupar WOMPI y Placetopay en una sola opción
    const grouped: { label: string; value: string }[] = [];
    let addedWompi      = false;
    let addedPlacetopay = false;

    for (const m of raw) {
      if (m.toUpperCase().startsWith("WOMPI")) {
        if (!addedWompi) { grouped.push({ label: "WOMPI", value: "WOMPI%" }); addedWompi = true; }
      } else if (m.toLowerCase().startsWith("placetopay")) {
        if (!addedPlacetopay) { grouped.push({ label: "Placetopay", value: "Placetopay%" }); addedPlacetopay = true; }
      } else {
        grouped.push({ label: m, value: m });
      }
    }

    setMethods(grouped);
  }, []);

  const fetchData = useCallback(async (currentPage = 1) => {
    if (abortControllerRef.current) abortControllerRef.current.abort();
    abortControllerRef.current = new AbortController();
    const signal = abortControllerRef.current.signal;

    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    const params = new URLSearchParams();
    if (search)        params.set("search", search);
    if (paymentMethod) params.set("payment_method", paymentMethod);
    if (regFrom)       params.set("reg_from", regFrom);
    if (regTo)         params.set("reg_to", regTo);
    if (payFrom)       params.set("pay_from", payFrom);
    if (payTo)         params.set("pay_to", payTo);
    if (categoria)     params.set("categoria", categoria);
    params.set("page", String(currentPage));

    try {
      const res  = await fetch(`/api/transactions?${params}`, { signal });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudieron cargar los pagos");
      setData(json.data || []);
      setTotal(json.count || 0);
      setLastUpdate(new Date());
      setNewRecords(false);
      cargarHistorial(json.data || []);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  }, [search, paymentMethod, regFrom, regTo, payFrom, payTo, categoria, cargarHistorial]);

  useEffect(() => {
    fetchMethods();
  }, [fetchMethods]);

  const cargarMotivos = useCallback(async () => {
    try {
      const res  = await fetch("/api/pagos-apartados/motivos");
      const json = await res.json();
      if (res.ok) setMotivos(json.data ?? []);
    } catch {
      // falla silenciosa: sin catálogo el panel deja escribir el motivo igual
    }
  }, []);

  // IIFE async adentro: el lint rechaza llamar desde el cuerpo del efecto a una
  // función que hace setState, aunque el setState vaya después de un await.
  useEffect(() => {
    (async () => { await cargarMotivos(); })();
  }, [cargarMotivos]);

  useEffect(() => {
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    searchTimeout.current = setTimeout(() => {
      setPage(1);
      fetchData(1);
    }, 400);
    return () => { if (searchTimeout.current) clearTimeout(searchTimeout.current); };
  }, [search, paymentMethod, regFrom, regTo, payFrom, payTo, categoria, fetchData]);

  // Polling silencioso cada 30 segundos para detectar nuevos registros
  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const params = new URLSearchParams();
        if (search)        params.set("search", search);
        if (paymentMethod) params.set("payment_method", paymentMethod);
        if (regFrom)       params.set("reg_from", regFrom);
        if (regTo)         params.set("reg_to", regTo);
        if (payFrom)       params.set("pay_from", payFrom);
        if (payTo)         params.set("pay_to", payTo);
        if (categoria)     params.set("categoria", categoria);
        params.set("page", "1");

        const res  = await fetch(`/api/transactions?${params}`);
        const json = await res.json();
        if (res.ok && json.count > total) setNewRecords(true);
      } catch {
        // falla silenciosa, no interrumpir al usuario
      }
    }, 30_000);
    return () => clearInterval(interval);
  }, [search, paymentMethod, regFrom, regTo, payFrom, payTo, categoria, total]);


  const totalPages = Math.ceil(total / PAGE_SIZE);


  const handlePage = (p: number) => {
    setPage(p);
    fetchData(p);
  };

  const alternarDl = () => {
    if (!dlAbierto) { setDlAbierto(true); setDlCierra(false); return; }
    setDlCierra(true);
    setTimeout(() => { setDlAbierto(false); setDlCierra(false); }, 300);
  };
  const alternarPanel = () => {
    if (!panelAbierto) { setPanelAbierto(true); setPanelCierra(false); return; }
    setPanelCierra(true);
    setTimeout(() => { setPanelAbierto(false); setPanelCierra(false); }, 400);
  };
  const alternarMenu = (mk: string) => {
    if (menuApartar !== mk) { setMenuApartar(mk); setMenuCierra(false); return; }
    setMenuCierra(true);
    setTimeout(() => { setMenuApartar((m) => (m === mk ? null : m)); setMenuCierra(false); }, 400);
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        if (dlAbierto) alternarDl();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dlAbierto]);

  const downloadExcel = async () => {
    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    const params = new URLSearchParams();
    if (search)        params.set("search", search);
    if (paymentMethod) params.set("payment_method", paymentMethod);
    if (regFrom)       params.set("reg_from", regFrom);
    if (regTo)         params.set("reg_to", regTo);
    if (payFrom)       params.set("pay_from", payFrom);
    if (payTo)         params.set("pay_to", payTo);
    if (categoria)     params.set("categoria", categoria);

    try {
      const res  = await fetch(`/api/transactions/download?${params}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      const allRows = json.data || [];
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros de fecha para acotar la búsqueda.");
      }
      const ws = XLSX.utils.json_to_sheet(allRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Transacciones");
      XLSX.writeFile(wb, `transacciones_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (err) {
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  };

  const downloadCSV = async () => {
    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    const params = new URLSearchParams();
    if (search)        params.set("search", search);
    if (paymentMethod) params.set("payment_method", paymentMethod);
    if (regFrom)       params.set("reg_from", regFrom);
    if (regTo)         params.set("reg_to", regTo);
    if (payFrom)       params.set("pay_from", payFrom);
    if (payTo)         params.set("pay_to", payTo);
    if (categoria)     params.set("categoria", categoria);

    try {
      const res  = await fetch(`/api/transactions/download?${params}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros de fecha para acotar la búsqueda.");
      }
      const rows: Record<string, unknown>[] = json.data || [];
      if (rows.length === 0) return;

      const headers = Object.keys(rows[0]);
      const csvLines = [
        headers.join(","),
        ...rows.map((row) =>
          headers.map((h) => {
            const val = row[h] ?? "";
            const str = String(val).replace(/"/g, '""');
            return str.includes(",") || str.includes("\n") || str.includes('"') ? `"${str}"` : str;
          }).join(",")
        ),
      ];

      const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement("a");
      a.href     = url;
      a.download = `transacciones_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  };

  // El pipeline corre 1 vez al día; una acción de confirmación aquí (marcar
  // matrícula/cesantías, corregir el documento) debe poder reprocesarse de
  // inmediato en vez de esperar al cron (spec §6). Best-effort: si falla, no
  // bloquea ni revierte lo ya guardado.
  const { fireTrigger, reprocesando, reprocesoBadge, marcaFila } = useReproceso(() => fetchData(page));

  // 🔵 Un botón que guarda se bloquea mientras otro guarda, y apartar/desmarcar
  // también mientras recalcula (pedido del 2/12/2026). El ref frena el doble clic
  // en el mismo instante, antes de que React alcance a pintar el botón apagado.
  const enCursoRef = useRef(false);
  const ocupado = rowSaving !== null || reprocesando;
  const empezar = (key: string) => {
    if (enCursoRef.current) return false;
    enCursoRef.current = true;
    setRowSaving(key);
    return true;
  };
  const terminar = () => { enCursoRef.current = false; setRowSaving(null); };

  // `opts` viene de la cola: el motivo y el "pago único" se leen al encolar, no al
  // mandar (para entonces la persona pudo haber cambiado las casillas de la fila).
  const handleMarcar = async (row: Transaction, tipo: TipoApartado, opts?: { enLote?: boolean; nota?: string; unico?: boolean }) => {
    const nota = tipo === "otros" ? (opts?.nota ?? otrosNota[row.matching_key] ?? "").trim() : undefined;
    if (tipo === "otros" && !nota) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoUsuario("Falta el motivo", "Elige uno de la lista o crea uno nuevo.") }));
      return;
    }
    if ((!opts?.enLote && ocupado) || !empezar(row.matching_key)) return;
    setRowError((prev) => ({ ...prev, [row.matching_key]: null }));
    setRowMessage((prev) => ({ ...prev, [row.matching_key]: "" }));
    try {
      const res  = await fetch("/api/transactions/mark", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          matching_key: row.matching_key,
          tipo,
          es_pago_unico: tipo === "matricula" ? (opts?.unico ?? !!pagoUnicoChecked[row.matching_key]) : undefined,
          nota,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo apartar el pago");
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key
        ? { ...r, categoria: tipo, motivo: tipo === "otros" ? (nota ?? null) : null }
        : r));
      setRowMessage((prev) => ({ ...prev, [row.matching_key]: "Marcado. Sale del proceso en el próximo cruce." }));
      setOtrosPanelOpen((prev) => ({ ...prev, [row.matching_key]: false }));
      if (tipo === "otros") {
        // El motivo pudo ser nuevo: que aparezca en el desplegable y en el filtro
        // sin recargar.
        setMotivoNuevo((prev) => ({ ...prev, [row.matching_key]: false }));
        cargarMotivos();
      }
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      if (!opts?.enLote) fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      terminar();
    }
  };

  const handleDesmarcar = async (row: Transaction, opts?: { enLote?: boolean }) => {
    if ((!opts?.enLote && ocupado) || !empezar(row.matching_key)) return;
    setRowError((prev) => ({ ...prev, [row.matching_key]: null }));
    try {
      const wasCesantias = row.categoria === "cesantias";
      const res  = await fetch(`/api/pagos-apartados?matching_key=${encodeURIComponent(row.matching_key)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo desmarcar el pago");
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key ? { ...r, categoria: "normal" } : r));
      setRowMessage((prev) => ({ ...prev, [row.matching_key]: "Desmarcado. Vuelve al flujo normal." }));
      if (wasCesantias && row.transaction_code_1) {
        setRemovePatternOffer((prev) => ({ ...prev, [row.matching_key]: row.transaction_code_1 }));
      }
      // Acción sobre UN pago → reproceso puntual.
      if (!opts?.enLote) fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      terminar();
    }
  };

  const handleRemovePattern = async (matchingKey: string, descripcion: string) => {
    try {
      await fetch(`/api/cesantias-patrones?descripcion=${encodeURIComponent(descripcion)}`, { method: "DELETE" });
      setRowMessage((prev) => ({ ...prev, [matchingKey]: "Desmarcado. Patrón aprendido eliminado." }));
    } catch {
      // best-effort
    } finally {
      setRemovePatternOffer((prev) => {
        const next = { ...prev };
        delete next[matchingKey];
        return next;
      });
    }
  };

  const handleSaveDocumento = async (row: Transaction, opts?: { enLote?: boolean; valor?: string }) => {
    const nuevo = (opts?.valor ?? docEdits[row.matching_key] ?? row.identification).trim();
    if (!nuevo || nuevo === row.identification) return;
    if (!empezar(row.matching_key)) return;
    setRowError((prev) => ({ ...prev, [row.matching_key]: null }));
    setRowMessage((prev) => ({ ...prev, [row.matching_key]: "" }));
    try {
      const res  = await fetch("/api/transactions/correct-document", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matching_key: row.matching_key, documento_corregido: nuevo }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo corregir el documento");
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key ? { ...r, identification: nuevo } : r));
      setDocEdits((prev) => {
        const next = { ...prev };
        delete next[row.matching_key];
        return next;
      });
      // Una corrección vale SOLO para este pago: el pipeline dejó de recordarlas
      // por número (aplicarlas a ciegas le pisó el documento a otra persona).
      setRowMessage((prev) => ({ ...prev, [row.matching_key]: "Documento corregido para este pago. Se aplicará al terminar el recálculo." }));
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      if (!opts?.enLote) fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      terminar();
    }
  };

  // Hermano de handleSaveDocumento, y a propósito por separado: corregir uno NO
  // obliga a cambiar el otro. En Bancolombia el correo entra con el número de la
  // REFERENCIA 1 del PDF —el documento dice quién es la persona, el correo dice
  // qué escribió en el banco— y el pipeline busca el CORREO(2) con las dos
  // referencias, así que pisar el correo le apaga el segundo candidato.
  //
  // ⚠️ Vale para TODAS las fuentes, sin condición por payment_method: en WOMPI,
  // Stripe y PlaceToPay el correo es un correo de verdad y también se escribe mal.
  //
  // No hay sugerencia tipo DocumentHistoryHint: no existe tabla de correcciones
  // de correo (la ruta no escribe documento_correcciones cuando solo cambia esto).
  const handleSaveCorreo = async (row: Transaction, opts?: { enLote?: boolean; valor?: string }) => {
    const nuevo = (opts?.valor ?? correoEdits[row.matching_key] ?? row.email ?? "").trim();
    if (!nuevo || nuevo === row.email) return;
    if (!empezar(row.matching_key)) return;
    setRowError((prev) => ({ ...prev, [row.matching_key]: null }));
    setRowMessage((prev) => ({ ...prev, [row.matching_key]: "" }));
    try {
      const res  = await fetch("/api/transactions/correct-document", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matching_key: row.matching_key, correo_corregido: nuevo }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo corregir el correo");
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key ? { ...r, email: nuevo } : r));
      setCorreoEdits((prev) => {
        const next = { ...prev };
        delete next[row.matching_key];
        return next;
      });
      setRowMessage((prev) => ({ ...prev, [row.matching_key]: "Correo corregido para este pago. Se aplicará al terminar el recálculo." }));
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      if (!opts?.enLote) fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      terminar();
    }
  };

  // 🔵 Documento y correo NO se bloquean mientras algo guarda o recalcula: lo que se
  // corrige en ese rato queda EN ESPERA —se ve en la casilla, no se guarda— y al
  // terminar se manda todo junto, con UN solo recálculo (pedido del 2/12/2026, el
  // mismo de Cartera). Desde el 4/12 apartar y desmarcar también hacen cola (pedido
  // del área: no esperar a que termine una matrícula para apartar la siguiente).
  // 🔴 Nada sale mientras algo corre, y la cola se manda de a UNO (`await`): así
  // ningún cambio pisa al anterior. La cola vive en el navegador: recargar la pierde
  // (por eso el aviso de `beforeunload`).
  // ⚠️ Con un solo pago el recálculo sigue siendo puntual; con varios va SIN
  // matchingKey (la cadena completa): el modo puntual reprocesa un solo pago.
  // Apartar y desmarcar comparten llave (`ap:<mk>`): el último clic sobre un pago manda.
  type CambioEnEspera = {
    tipo: "doc" | "correo" | "apartar" | "desmarcar";
    matchingKey: string;
    valor: string;
    row: Transaction;
    apartado?: { tipo: TipoApartado; nota?: string; unico?: boolean };
  };
  const [enEspera, setEnEspera] = useState<Record<string, CambioEnEspera>>({});
  const loteRef = useRef(false);
  const llaveEspera = (c: CambioEnEspera) => `${c.tipo === "apartar" || c.tipo === "desmarcar" ? "ap" : c.tipo}:${c.matchingKey}`;
  const encolar = (c: CambioEnEspera) => setEnEspera((prev) => ({ ...prev, [llaveEspera(c)]: c }));
  const guardarOEsperar = (cambio: Omit<CambioEnEspera, "row">, row: Transaction) => {
    if (ocupado || loteRef.current) { encolar({ ...cambio, row }); return; }
    if (cambio.tipo === "doc") handleSaveDocumento(row);
    else handleSaveCorreo(row);
  };
  const apartarOEsperar = (row: Transaction, tipo: TipoApartado) => {
    const mk = row.matching_key;
    const nota = tipo === "otros" ? (otrosNota[mk] ?? "").trim() : undefined;
    if (tipo === "otros" && !nota) {
      setRowError((prev) => ({ ...prev, [mk]: avisoUsuario("Falta el motivo", "Elige uno de la lista o crea uno nuevo.") }));
      return;
    }
    if (!(ocupado || loteRef.current)) { handleMarcar(row, tipo); return; }
    const unico = tipo === "matricula" ? !!pagoUnicoChecked[mk] : undefined;
    encolar({ tipo: "apartar", matchingKey: mk, valor: etiquetaCategoria(tipo, nota ?? null), row, apartado: { tipo, nota, unico } });
    setRowError((prev) => ({ ...prev, [mk]: null }));
    setOtrosPanelOpen((prev) => ({ ...prev, [mk]: false }));
    setMenuApartar((m) => (m === mk ? null : m));
  };
  const desmarcarOEsperar = (row: Transaction) => {
    if (!(ocupado || loteRef.current)) { handleDesmarcar(row); return; }
    encolar({ tipo: "desmarcar", matchingKey: row.matching_key, valor: "Desmarcar", row });
  };
  const quitarDeEspera = (llave: string) => setEnEspera((prev) => { const n = { ...prev }; delete n[llave]; return n; });
  const nEnEspera = Object.keys(enEspera).length;
  useEffect(() => {
    if (reprocesando || rowSaving !== null || loteRef.current || nEnEspera === 0) return;
    loteRef.current = true;
    const cambios = Object.values(enEspera);
    (async () => {
      setEnEspera({});
      for (const c of cambios) {
        // La fila RECIÉN leída: el recálculo que se esperaba pudo haberla cambiado.
        // Si ya no está en la página (un filtro la sacó), la copia de cuando se encoló.
        const row = data.find((r) => r.matching_key === c.matchingKey) ?? c.row;
        if (c.tipo === "doc") await handleSaveDocumento(row, { enLote: true, valor: c.valor });
        else if (c.tipo === "correo") await handleSaveCorreo(row, { enLote: true, valor: c.valor });
        else if (c.tipo === "apartar" && c.apartado) await handleMarcar(row, c.apartado.tipo, { enLote: true, nota: c.apartado.nota, unico: c.apartado.unico });
        else if (c.tipo === "desmarcar") await handleDesmarcar(row, { enLote: true });
      }
      loteRef.current = false;
      const llaves = [...new Set(cambios.map((c) => c.matchingKey))];
      if (llaves.length === 1) fireTrigger(llaves[0], { matchingKey: llaves[0] });
      else if (llaves.length > 1) fireTrigger();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reprocesando, rowSaving, nEnEspera]);
  useEffect(() => {
    if (nEnEspera === 0) return;
    const avisar = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", avisar);
    return () => window.removeEventListener("beforeunload", avisar);
  }, [nEnEspera]);

  const fmt = (v: string | null) => v || "—";
  const fmtMonto = (v: number | null) =>
    v != null ? new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(v) : "—";


  // ── Rediseño (lienzo «3 · Consolidado», Filtros B) ──────────────────────────
  const SVG = { fill: "none", stroke: "currentColor", strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  const LAPIZ = <svg width="13" height="13" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>;
  const CHECK = <svg width="14" height="14" viewBox="0 0 24 24" strokeWidth={2.6} {...SVG}><path d="M20 6 9 17l-5-5" /></svg>;
  const EQUIS = <svg width="12" height="12" viewBox="0 0 24 24" strokeWidth={2.2} {...SVG}><path d="M6 6l12 12M18 6 6 18" /></svg>;

  const hoyISO = diaBogota(0);
  const ayerISO = diaBogota(-1);
  const etiquetaDia = (iso: string) => {
    if (!iso) return "Sin fecha";
    const d = new Date(`${iso}T12:00:00`);
    const largo = d.toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long" });
    return iso === hoyISO ? `Hoy · ${largo}` : iso === ayerISO ? `Ayer · ${largo}` : largo.charAt(0).toUpperCase() + largo.slice(1);
  };
  const nomDia = (iso: string) => iso === hoyISO ? "hoy" : iso === ayerISO ? "ayer" : iso.split("-").reverse().join("/");

  // «Para revisar» se calcula sobre la página que se ve: las alertas las arma la ruta
  // solo para esa página (no hay una columna en la base). Por eso el número dice
  // «en esta página» y no se presenta como un total.
  const revisar = (r: Transaction) => r.alerta_posible_doble_cobro || r.alerta_documento_repetido || !!r.matching_key?.endsWith("(duplicado)");
  const nRevisar = data.filter(revisar).length;
  const segmento = soloRevisar ? "revisar" : categoria === "apartados" ? "apartados" : "todos";
  const visibles = soloRevisar ? data.filter(revisar) : data;

  const dias: { iso: string; filas: Transaction[] }[] = [];
  for (const r of visibles) {
    const iso = (r.registration_date || "").slice(0, 10);
    const ult = dias[dias.length - 1];
    if (ult && ult.iso === iso) ult.filas.push(r);
    else dias.push({ iso, filas: [r] });
  }

  const CATS: [string, string][] = [["normal", "Normal"], ["matricula", "Matrícula"], ["cesantias", "Cesantías"], ["pago_llave", "Pago por llave"], ["numeros_uc", "Números de UC"], ["cheque", "Cheque"], ["otros", "Otros (todos los motivos)"]];
  const nomCategoria = (c: string) => c.startsWith("otros:") ? `Otros: ${c.slice(6)}` : (CATS.find((x) => x[0] === c)?.[1] ?? c);
  const nomMedio = (v: string) => methods.find((m) => m.value === v)?.label ?? v;

  const activos: { txt: string; quitar: () => void }[] = [];
  if (paymentMethod) activos.push({ txt: `Medio de pago: ${nomMedio(paymentMethod)}`, quitar: () => { setPaymentMethod(""); setPage(1); } });
  if (categoria && categoria !== "apartados") activos.push({ txt: `Categoría: ${nomCategoria(categoria)}`, quitar: () => { setCategoria(""); setPage(1); } });
  if (payFrom || payTo) activos.push({ txt: payFrom && payFrom === payTo ? `Pago: ${nomDia(payFrom)}` : `Pago ${payFrom ? `desde ${nomDia(payFrom)} ` : ""}${payTo ? `hasta ${nomDia(payTo)}` : ""}`, quitar: () => { setPayFrom(""); setPayTo(""); setPage(1); } });
  if (regFrom || regTo) activos.push({ txt: regFrom && regFrom === regTo ? `Registro: ${nomDia(regFrom)}` : `Registro ${regFrom ? `desde ${nomDia(regFrom)} ` : ""}${regTo ? `hasta ${nomDia(regTo)}` : ""}`, quitar: () => { setRegFrom(""); setRegTo(""); setPage(1); } });
  const limpiar = () => { setPaymentMethod(""); setCategoria(categoria === "apartados" ? "apartados" : ""); setPayFrom(""); setPayTo(""); setRegFrom(""); setRegTo(""); setPage(1); };

  const desde = Math.max(1, Math.min(page - 2, Math.max(1, totalPages - 4)));
  const paginas = Array.from({ length: Math.min(5, Math.max(totalPages, 1)) }, (_, i) => desde + i).filter((n) => n <= Math.max(totalPages, 1));

  const editar = (campo: "doc" | "correo", row: Transaction) => {
    setEditando(`${campo}:${row.matching_key}`);
    if (campo === "doc") setDocEdits((prev) => ({ ...prev, [row.matching_key]: prev[row.matching_key] ?? row.identification ?? "" }));
    else setCorreoEdits((prev) => ({ ...prev, [row.matching_key]: prev[row.matching_key] ?? row.email ?? "" }));
  };
  const soltarEdicion = (campo: "doc" | "correo", row: Transaction) => {
    setEditando(null);
    if (campo === "doc") setDocEdits((prev) => { const n = { ...prev }; delete n[row.matching_key]; return n; });
    else setCorreoEdits((prev) => { const n = { ...prev }; delete n[row.matching_key]; return n; });
  };

  const rangoFechas = (de: string, a: string, setDe: (v: string) => void, setA: (v: string) => void) => (
    <>
      <div className="chipsF">
        {([["", "Todos los días"], [hoyISO, `Hoy · ${hoyISO.slice(8)}/${hoyISO.slice(5, 7)}`], [ayerISO, `Ayer · ${ayerISO.slice(8)}/${ayerISO.slice(5, 7)}`]] as [string, string][]).map(([v, n]) => (
          <button key={n} type="button" className={`chip ${(v === "" ? !de && !a : de === v && a === v) ? "on" : ""}`} onClick={() => { setDe(v); setA(v); setPage(1); }}>{n}</button>
        ))}
      </div>
      <div className="rango">
        <label>Desde <input type="date" value={de} onChange={(e) => { setDe(e.target.value); setPage(1); }} /></label>
        <label>hasta <input type="date" value={a} onChange={(e) => { setA(e.target.value); setPage(1); }} /></label>
      </div>
    </>
  );

  return (
    <div className="rd-consol">
      {reprocesoBadge}
      <div className="wrap">
        <div className="page">
          <div className="head">
            <div>
              <h1>Consolidado</h1>
              <p className="lede">
                Todos los pagos que entraron. Toca un documento o un correo para corregirlo.
                {lastUpdate && <span className="hora num">Actualizado a las {lastUpdate.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })}</span>}
              </p>
            </div>
            <div className="dlw" ref={dropdownRef}>
              <button className={`btn2 ${dlAbierto ? "activo" : ""}`} type="button" onClick={() => alternarDl()} aria-expanded={dlAbierto} disabled={loading || total === 0}>
                <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 4v12m0 0 4-4m-4 4-4-4" /><path d="M4 18v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" /></svg>
                Descargar
                <svg className={`flecha ${dlAbierto && !dlCierra ? "gira" : ""}`} width="14" height="14" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {dlAbierto && (
                <div className={`dlmenu ${dlCierra ? "cierra" : ""}`}>
                  <button type="button" className="dlop" onClick={() => { alternarDl(); downloadExcel(); }}>Excel (.xlsx)</button>
                  <button type="button" className="dlop" onClick={() => { alternarDl(); downloadCSV(); }}>CSV</button>
                </div>
              )}
            </div>
          </div>

          <div className="barra">
            <div className="seg" role="group" aria-label="Qué mostrar">
              <button type="button" className={segmento === "todos" ? "on" : ""} onClick={() => { setSoloRevisar(false); if (categoria === "apartados") { setCategoria(""); setPage(1); } }}>
                Todos {segmento === "todos" && <span className="n">{total.toLocaleString("es-CO")}</span>}
              </button>
              <button type="button" className={segmento === "revisar" ? "on" : ""} onClick={() => setSoloRevisar(true)} title="Alertas de la página que estás viendo">
                Para revisar <span className={`n ${nRevisar ? "rojo" : ""}`}>{nRevisar}</span>
              </button>
              <button type="button" className={segmento === "apartados" ? "on" : ""} onClick={() => { setSoloRevisar(false); setCategoria("apartados"); setPage(1); }}>
                Apartados {segmento === "apartados" && <span className="n">{total.toLocaleString("es-CO")}</span>}
              </button>
            </div>
            <label className="buscar">
              <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <span className="sr">Buscar</span>
              <input type="search" placeholder="Documento, correo, código o VAL" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <button className={`btn2 ${activos.length || panelAbierto ? "activo" : ""}`} type="button" onClick={() => alternarPanel()} aria-expanded={panelAbierto}>
              <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M4 6h16M7 12h10M10 18h4" /></svg>
              Filtros
              {activos.length > 0 && <span className="cuenta">{activos.length}</span>}
            </button>
          </div>

          {panelAbierto && (
            <div className={`fpanel ${panelCierra ? "cierra" : ""}`}>
              <div className="fg">
                <span className="fl">Medio de pago</span>
                <div className="chipsF">
                  <button type="button" className={`chip ${!paymentMethod ? "on" : ""}`} onClick={() => { setPaymentMethod(""); setPage(1); }}>Todos</button>
                  {methods.map((m) => (
                    <button key={m.value} type="button" className={`chip ${paymentMethod === m.value ? "on" : ""}`} onClick={() => { setPaymentMethod(m.value); setPage(1); }}>{m.label}</button>
                  ))}
                </div>
              </div>
              <div className="fg">
                <span className="fl">Categoría</span>
                <div className="chipsF">
                  <button type="button" className={`chip ${!categoria || categoria === "apartados" ? "on" : ""}`} onClick={() => { setCategoria(categoria === "apartados" ? "apartados" : ""); setPage(1); }}>Todas</button>
                  {CATS.map(([v, n]) => (
                    <button key={v} type="button" className={`chip ${categoria === v ? "on" : ""}`} onClick={() => { setCategoria(v); setPage(1); }}>{n}</button>
                  ))}
                  {motivos.map((m) => (
                    <button key={m.nombre} type="button" className={`chip ${categoria === `otros:${m.nombre}` ? "on" : ""}`} onClick={() => { setCategoria(`otros:${m.nombre}`); setPage(1); }}>
                      Otros: {m.nombre}{m.usos > 0 ? ` (${m.usos})` : ""}
                    </button>
                  ))}
                </div>
              </div>
              <div className="fg"><span className="fl">Fecha de pago</span>{rangoFechas(payFrom, payTo, setPayFrom, setPayTo)}</div>
              <div className="fg"><span className="fl">Fecha de registro</span>{rangoFechas(regFrom, regTo, setRegFrom, setRegTo)}</div>
              <div className="fpie">
                {activos.length > 0 && <button className="limpiar" type="button" onClick={limpiar}>Limpiar filtros</button>}
                <button className="btnP" type="button" onClick={() => alternarPanel()}>Ver {total.toLocaleString("es-CO")} pagos</button>
              </div>
            </div>
          )}
          {!panelAbierto && activos.length > 0 && (
            <div className="activos">
              {activos.map((a) => (
                <button key={a.txt} type="button" className="act" onClick={a.quitar} aria-label={`Quitar ${a.txt}`}>{a.txt}{EQUIS}</button>
              ))}
              <button className="limpiar" type="button" onClick={limpiar}>Limpiar filtros</button>
            </div>
          )}

          <AvisoError aviso={fetchError} onCerrar={() => setFetchError(null)} className="" />
          {fetchNota && <p className="aviso-n">{fetchNota}</p>}

          {/* Por qué los botones no responden: sin esto un botón apagado se lee como roto. */}
          {(ocupado || nEnEspera > 0) && (
            <div role="status" className="ocupadoB">
              {ocupado && <span className="giraA" aria-hidden="true" />}
              <span className="t">
                {rowSaving !== null ? "Guardando… " : ocupado ? "Recalculando… " : ""}
                {nEnEspera > 0
                  ? `${nEnEspera === 1 ? "1 cambio en cola" : `${nEnEspera} cambios en cola`}: se mandan solos, uno detrás de otro, cuando termine.`
                  : "Lo que apartes o corrijas mientras tanto queda en cola y se manda solo al terminar."}
              </span>
              {nEnEspera > 0 && <button type="button" className="limpiar" onClick={() => setEnEspera({})}>Descartar</button>}
            </div>
          )}

          {newRecords && (
            <button type="button" className="nuevos" onClick={() => fetchData(1)}>
              <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 5v14M5 12l7 7 7-7" /></svg>
              Entraron pagos nuevos · ver
            </button>
          )}

          <div className="tabla" ref={tableContainerRef}>
            <div className="tr th">
              <span>Registro</span><span>Documento</span><span>Pago</span><span>Código 1</span><span>Código 2</span><span>Correo</span><span>Programa</span><span>Teléfono</span><span className="r">Valor</span><span>Medio</span><span>Categoría</span><span className="acc">Acciones</span>
            </div>
            <div className="cuerpo">
              {loading && data.length === 0 && Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="tr cargando"><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /><span className="acc" /></div>
              ))}
              {dias.map((d) => {
                const suma = d.filas.reduce((a, r) => a + (Number(r.payment_amount) || 0), 0);
                return (
                  <Fragment key={d.iso}>
                    <div className="dia">
                      <b>{etiquetaDia(d.iso)}</b>
                      <span className="num">{d.filas.length} {d.filas.length === 1 ? "pago" : "pagos"} · {fmtMonto(suma)}</span>
                    </div>
                    {d.filas.map((row) => {
                      const mk = row.matching_key;
                      const saving = rowSaving === mk;
                      const isNormal = row.categoria === "normal";
                      const manual = row.categoria === "matricula" || row.categoria === "cesantias" || row.categoria === "otros";
                      const patternOffer = removePatternOffer[mk];
                      const docValue = docEdits[mk] ?? row.identification;
                      const docChanged = docValue.trim() !== "" && docValue.trim() !== row.identification;
                      const correoValue = correoEdits[mk] ?? row.email ?? "";
                      const correoChanged = correoValue.trim() !== "" && correoValue.trim() !== row.email;
                      const editDoc = editando === `doc:${mk}`;
                      const editCorreo = editando === `correo:${mk}`;
                      const menuAbierto = menuApartar === mk && isNormal;
                      const clase = row.alerta_posible_doble_cobro ? "doble" : row.alerta_documento_repetido ? "mdia" : mk?.endsWith("(duplicado)") ? "llave" : "";
                      return (
                        <Fragment key={row.id}>
                          <div className={`tr fila ${clase}`}>
                            <span className="num">{fmt(row.registration_date)}</span>
                            <span>
                              {enEspera[`doc:${mk}`] ? (
                                <span className="espC" title="Se guarda sola cuando termine lo que está corriendo">En espera · {enEspera[`doc:${mk}`].valor}</span>
                              ) : editDoc ? (
                                <span className="enedicion">
                                  <input aria-label="Documento" autoFocus value={docValue} disabled={saving}
                                    onChange={(e) => setDocEdits((prev) => ({ ...prev, [mk]: e.target.value }))}
                                    onKeyDown={(e) => { if (e.key === "Escape") soltarEdicion("doc", row); if (e.key === "Enter" && docChanged) { guardarOEsperar({ tipo: "doc", matchingKey: mk, valor: docValue.trim() }, row); setEditando(null); } }} />
                                  {docChanged && (
                                    <button className={`ok ${ocupado ? "esperar" : ""}`} type="button" disabled={saving}
                                      title={ocupado ? "Dejar en espera: se guarda sola cuando termine lo que está corriendo" : "Guardar corrección de documento"}
                                      onClick={() => { guardarOEsperar({ tipo: "doc", matchingKey: mk, valor: docValue.trim() }, row); setEditando(null); }}>{CHECK}</button>
                                  )}
                                </span>
                              ) : (
                                <button className="edit mono" type="button" onClick={() => editar("doc", row)} title="Corregir el documento de este pago">
                                  <span className="trunc">{docValue || "—"}</span>{LAPIZ}
                                </button>
                              )}
                              {row.alerta_posible_doble_cobro && <span className="doble-t" title="Mismo documento, mismo día y mismo monto">Posible doble cobro</span>}
                              {!row.alerta_posible_doble_cobro && row.alerta_documento_repetido && <span className="dia-t" title="Este documento tiene más de un pago el mismo día">Varios pagos el mismo día</span>}
                              {mk?.endsWith("(duplicado)") && <span className="llave-t" title="Bancolombia generó la misma llave para dos pagos el mismo día">Llave repetida del banco</span>}
                              {!editDoc && (
                                <DocumentHistoryHint estilo="chips" matchingKey={mk} documento={row.identification} correcciones={correcciones}
                                  onSugerencia={(doc) => { setEditando(`doc:${mk}`); setDocEdits((prev) => ({ ...prev, [mk]: doc })); }} />
                              )}
                              {marcaFila(mk)}
                            </span>
                            <span className="num">{fmt(row.payment_date)}</span>
                            <span className="mono trunc" title={row.transaction_code_1 ?? ""}>{fmt(row.transaction_code_1)}</span>
                            <span className="mono trunc" title={row.transaction_code_2 ?? ""}>{fmt(row.transaction_code_2)}</span>
                            <span>
                              {enEspera[`correo:${mk}`] ? (
                                <span className="espC" title="Se guarda solo cuando termine lo que está corriendo">En espera · {enEspera[`correo:${mk}`].valor}</span>
                              ) : editCorreo ? (
                                <span className="enedicion">
                                  <input aria-label="Correo" autoFocus value={correoValue} disabled={saving}
                                    onChange={(e) => setCorreoEdits((prev) => ({ ...prev, [mk]: e.target.value }))}
                                    onKeyDown={(e) => { if (e.key === "Escape") soltarEdicion("correo", row); if (e.key === "Enter" && correoChanged) { guardarOEsperar({ tipo: "correo", matchingKey: mk, valor: correoValue.trim() }, row); setEditando(null); } }} />
                                  {correoChanged && (
                                    <button className={`ok ${ocupado ? "esperar" : ""}`} type="button" disabled={saving}
                                      title={ocupado ? "Dejar en espera: se guarda solo cuando termine lo que está corriendo" : "Guardar corrección de correo"}
                                      onClick={() => { guardarOEsperar({ tipo: "correo", matchingKey: mk, valor: correoValue.trim() }, row); setEditando(null); }}>{CHECK}</button>
                                  )}
                                </span>
                              ) : (
                                <button className="edit" type="button" onClick={() => editar("correo", row)} title="Corregir el correo de este pago (el documento no cambia)">
                                  <span className="trunc">{correoValue || "—"}</span>{LAPIZ}
                                </button>
                              )}
                            </span>
                            <span className="mono prog">{fmt(row.program)}</span>
                            <span className="num">{fmt(row.phone)}</span>
                            <span className="r">
                              <span className="valor num">{fmtMonto(row.payment_amount)}</span>
                              {row.payment_amount > PAGO_UNICO_THRESHOLD && isNormal && <span className="alto-t" title="Monto alto: posible pago único / matrícula, solo sugerencia">¿matrícula?</span>}
                            </span>
                            <span className="trunc" title={row.payment_method ?? ""}>{fmt(row.payment_method)}</span>
                            <span><span className={`cat ${isNormal ? "" : "ap"}`}><i />{etiquetaCategoria(row.categoria, row.motivo)}</span></span>
                            <span className="acc">
                              {enEspera[`ap:${mk}`] ? (
                                <button className="espC" type="button" onClick={() => quitarDeEspera(`ap:${mk}`)} title="Se manda solo cuando termine lo que está corriendo. Clic para sacarlo de la cola">
                                  En cola · {enEspera[`ap:${mk}`].valor}{EQUIS}
                                </button>
                              ) : isNormal ? (
                                <button className="apartar" type="button" onClick={() => alternarMenu(mk)} title={ocupado ? "Lo que elijas queda en cola y se manda solo al terminar" : undefined} aria-expanded={menuAbierto}>
                                  Apartar<svg className={`flecha ${menuAbierto && !menuCierra ? "gira" : ""}`} width="12" height="12" viewBox="0 0 24 24" strokeWidth={2.2} {...SVG}><path d="m6 9 6 6 6-6" /></svg>
                                </button>
                              ) : manual ? (
                                <button className="apartar" type="button" onClick={() => desmarcarOEsperar(row)} disabled={saving} title={ocupado ? "Queda en cola y se manda solo al terminar" : undefined}>
                                  {saving ? "Guardando…" : "Desmarcar"}
                                </button>
                              ) : (
                                <span className="auto" title="Lo apartó el proceso solo; no se desmarca desde aquí">Automático</span>
                              )}
                            </span>
                          </div>

                          {menuAbierto && (
                            <div className={`menuA ${menuCierra ? "cierra" : ""}`}>
                              <div className="mfila">
                                <b>Apartar como</b>
                                <button type="button" className="chip" disabled={saving} onClick={() => apartarOEsperar(row, "matricula")}>Matrícula</button>
                                <label className="unico" title="Matrícula pagada en un solo pago">
                                  <input type="checkbox" checked={!!pagoUnicoChecked[mk]} onChange={(e) => setPagoUnicoChecked((prev) => ({ ...prev, [mk]: e.target.checked }))} />
                                  pago único
                                </label>
                                <button type="button" className="chip" disabled={saving} onClick={() => apartarOEsperar(row, "cesantias")}>Cesantías</button>
                                <button type="button" className={`chip ${otrosPanelOpen[mk] ? "on" : ""}`} onClick={() => setOtrosPanelOpen((prev) => ({ ...prev, [mk]: !prev[mk] }))}>Otros</button>
                              </div>
                              {otrosPanelOpen[mk] && (
                                <div className="mfila motivos">
                                  {/* 🔴 Se ELIGE de la lista; escribir es la excepción (Invariantes 2.11). */}
                                  <b>Motivo</b>
                                  {!motivoNuevo[mk] && motivos.map((m) => (
                                    <button key={m.nombre} type="button" className={`chip ${otrosNota[mk] === m.nombre ? "on" : ""}`} onClick={() => setOtrosNota((prev) => ({ ...prev, [mk]: m.nombre }))}>
                                      {m.nombre}{m.usos > 0 ? ` (${m.usos})` : ""}
                                    </button>
                                  ))}
                                  <button type="button" className={`chip nuevo ${motivoNuevo[mk] ? "on" : ""}`}
                                    onClick={() => { setMotivoNuevo((prev) => ({ ...prev, [mk]: !prev[mk] })); setOtrosNota((prev) => ({ ...prev, [mk]: "" })); }}>
                                    {motivoNuevo[mk] ? "Elegir uno existente" : "+ Motivo nuevo"}
                                  </button>
                                  {motivoNuevo[mk] && (
                                    <input className="nmot" autoFocus aria-label="Nombre del motivo nuevo" placeholder="Nombre del motivo nuevo" value={otrosNota[mk] ?? ""} onChange={(e) => setOtrosNota((prev) => ({ ...prev, [mk]: e.target.value }))} />
                                  )}
                                  <button type="button" className="conf2" disabled={saving} onClick={() => apartarOEsperar(row, "otros")}>{saving ? "Guardando…" : "Confirmar"}</button>
                                </div>
                              )}
                            </div>
                          )}

                          {patternOffer && (
                            <div className="nota patron" role="status">
                              <span>Volvió al proceso normal. <b>¿Olvidar también lo aprendido?</b> El sistema reconoce cesantías por cómo vienen escritas; si esta fue un error, conviene que no la repita.</span>
                              <button type="button" className="conf2" onClick={() => handleRemovePattern(mk, patternOffer)}>Sí, olvidarlo</button>
                              <button type="button" className="chip" onClick={() => setRemovePatternOffer((prev) => { const n = { ...prev }; delete n[mk]; return n; })}>No</button>
                            </div>
                          )}
                          {rowMessage[mk] && (
                            <div className="nota" role="status">{CHECK}{rowMessage[mk]}</div>
                          )}
                          {rowError[mk] && (
                            <div className="nota">
                              <AvisoError aviso={rowError[mk]} onCerrar={() => setRowError((prev) => ({ ...prev, [mk]: null }))} className="w-full max-w-xl" />
                            </div>
                          )}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                );
              })}
              {!loading && visibles.length === 0 && (
                <p className="vacio">{soloRevisar ? "Ningún pago de esta página tiene alertas." : "Ningún pago coincide con lo que buscas."}</p>
              )}
            </div>
          </div>

          <div className="pie2">
            <span className="num">
              <b>{total.toLocaleString("es-CO")}</b> pagos encontrados · página {page} de {Math.max(totalPages, 1)}
              {soloRevisar && " · mostrando solo los de esta página con alertas"}
            </span>
            <div className="pager" role="group" aria-label="Páginas">
              <button type="button" onClick={() => handlePage(1)} disabled={page === 1} aria-label="Primera página">«</button>
              <button type="button" onClick={() => handlePage(page - 1)} disabled={page === 1} aria-label="Página anterior">‹</button>
              {paginas.map((n) => (
                <button key={n} type="button" className={n === page ? "on" : ""} onClick={() => handlePage(n)}>{n}</button>
              ))}
              <button type="button" onClick={() => handlePage(page + 1)} disabled={page >= totalPages} aria-label="Página siguiente">›</button>
              <button type="button" onClick={() => handlePage(totalPages)} disabled={page >= totalPages} aria-label="Última página">»</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
