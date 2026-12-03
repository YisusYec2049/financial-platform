"use client";

import { Fragment, useEffect, useState, useCallback, useRef, useMemo, forwardRef, useImperativeHandle } from "react";
import { useAbreCierra } from "@/lib/useAbreCierra";
import * as XLSX from "xlsx";
import { useSessionState } from "@/lib/useSessionState";
import { useReproceso } from "@/lib/useReproceso";
import { useDocumentHistory } from "@/lib/useDocumentHistory";
import DocumentHistoryHint from "@/components/DocumentHistoryHint";
import AvisoError from "@/components/AvisoError";
import { avisoDe, errorDeRespuesta, type Aviso } from "@/lib/aviso";

export type CruceExcepcionesViewRef = { refresh: () => void; descargar: (formato: "excel" | "csv") => void };

type ExcepcionRow = {
  matching_key: string;
  identification: string;
  payment_date: string;
  transaction_code_1: string;
  transaction_code_2: string;
  email: string;
  payment_method: string;
  program: string;
  phone: string;
  payment_amount: number;
  incp: string | null;
  correo_2: string | null;
  nombre: string | null;
  metodo_de_pago: string | null;
  ci: string | null;
  cruce: string | null;
  excepcion_motivo: string | null;
  estado_cruce: string | null;
};

type EditState = { incp: string; correo_2: string; nombre: string; metodo_de_pago: string; ci: string };

type NoteInfo = { fuente: string; clave: string; comentario: string; actualizado_en: string };
type NoteKey = { fuente: string; clave: string };

const MOTIVO_LABEL: Record<string, string> = {
  sin_cruce: "Sin cruce",
  cruce_ambiguo: "Cruce ambiguo",
  cruce_discrepante: "Discrepante",
  sin_identificar_pagador: "Pagador sin identificar",
  cruce_unico: "Solo Correo(2) (sin INCP)",
  pendiente_asignar_incp: "Pendiente de asignar INCP",
};


const NOTA_FUENTE_LABEL: Record<string, string> = {
  incp: "Nota (INCP)",
  correo_bc2576: "Nota (correo Bancolombia)",
  correo_wompi: "Nota (correo Wompi)",
  correo_stripe: "Nota (correo Stripe)",
};

// Determina contra cuál hoja de correo se compara esta fila, según cruzar.py:
// BANCOLOMBIA -> correo_bc2576, WOMPI* -> correo_wompi, STRIPE_USA -> correo_stripe.
// Placetopay y otros medios no tienen lookup de correo_2, solo aplica INCP.
function correoFuente(paymentMethod: string | null): string | null {
  const pm = (paymentMethod || "").toUpperCase();
  if (pm === "BANCOLOMBIA") return "correo_bc2576";
  if (pm.startsWith("WOMPI")) return "correo_wompi";
  if (pm === "STRIPE_USA") return "correo_stripe";
  return null;
}

function noteKeysForRow(row: ExcepcionRow): NoteKey[] {
  const keys: NoteKey[] = [];
  if (row.identification?.trim()) keys.push({ fuente: "incp", clave: row.identification.trim() });
  const fuente = correoFuente(row.payment_method);
  if (fuente && row.email?.trim()) keys.push({ fuente, clave: row.email.trim().toLowerCase() });
  return keys;
}

const noteMapKey = (fuente: string, clave: string) => `${fuente}:${clave}`;

// Agrupa filas que comparten un mismo INCP o Correo(2) no vacío, para que
// aparezcan una debajo de la otra y sea fácil compararlas y resolver la ambigüedad.
function groupByIncpOrCorreo(rows: ExcepcionRow[]): { row: ExcepcionRow; grouped: boolean }[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    if (!parent.has(x)) parent.set(x, x);
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  rows.forEach((r) => find(r.matching_key));

  const byIncp = new Map<string, string>();
  const byCorreo = new Map<string, string>();
  for (const r of rows) {
    const incpKey = r.incp?.trim().toLowerCase();
    if (incpKey) {
      if (byIncp.has(incpKey)) union(r.matching_key, byIncp.get(incpKey)!);
      else byIncp.set(incpKey, r.matching_key);
    }
    const correoKey = r.correo_2?.trim().toLowerCase();
    if (correoKey) {
      if (byCorreo.has(correoKey)) union(r.matching_key, byCorreo.get(correoKey)!);
      else byCorreo.set(correoKey, r.matching_key);
    }
  }

  const groupSize = new Map<string, number>();
  for (const r of rows) {
    const root = find(r.matching_key);
    groupSize.set(root, (groupSize.get(root) ?? 0) + 1);
  }

  const groupOrder: string[] = [];
  const seen = new Set<string>();
  const buckets = new Map<string, ExcepcionRow[]>();
  for (const r of rows) {
    const root = find(r.matching_key);
    if (!seen.has(root)) { seen.add(root); groupOrder.push(root); }
    if (!buckets.has(root)) buckets.set(root, []);
    buckets.get(root)!.push(r);
  }

  const result: { row: ExcepcionRow; grouped: boolean }[] = [];
  for (const root of groupOrder) {
    const grouped = (groupSize.get(root) ?? 1) > 1;
    for (const row of buckets.get(root)!) result.push({ row, grouped });
  }
  return result;
}

/** El título y la explicación de cada carpeta de la bandeja (rediseño, Identificación). */
const BANDEJA_TEXTO: Record<string, [string, string]> = {
  "": ["Todas las excepciones", "Los pagos que el cruce no resolvió, de todos los motivos."],
  sin_cruce: ["Sin cruce", "No se encontró a quién pertenece el pago."],
  cruce_ambiguo: ["Cruce ambiguo", "El pago calza con más de una inscripción. Descarta el número que no es de la persona, o corrige el INCP."],
  cruce_discrepante: ["Discrepante", "El INCP y el Correo(2) apuntan a personas distintas."],
  sin_identificar_pagador: ["Pagador sin identificar", "Falta saber quién pagó: nombre, método y CI."],
  cruce_unico: ["Solo Correo(2)", "Cruzó por el Correo(2), sin INCP."],
  pendiente_asignar_incp: ["Falta asignar INCP", "El correo o el nombre ya están registrados; falta que el equipo asigne el INCP."],
  no_identificable: ["No identificado", "Pagos cerrados a mano porque no se supo de quién son. «Identificar» los vuelve a abrir."],
};

type Props = {
  /** La carpeta de la bandeja: un `excepcion_motivo`, `no_identificable` o "" (todas). */
  motivo: string;
  /** Cada lectura termina avisando, para que la bandeja recalcule sus números. */
  onRecargado?: () => void;
};

const CruceExcepcionesView = forwardRef<CruceExcepcionesViewRef, Props>(function CruceExcepcionesView({ motivo, onRecargado }, ref) {
  const [data, setData]                   = useState<ExcepcionRow[]>([]);
  const [total, setTotal]                 = useState(0);
  const [page, setPage]                   = useState(1);
  const [loading, setLoading]             = useState(false);
  const [search, setSearch]               = useSessionState("cruce_excepciones.search", "");
  // El motivo lo elige la bandeja (antes era un desplegable de esta vista).
  const excepcionMotivo = motivo;
  const onRecargadoRef = useRef(onRecargado);
  useEffect(() => { onRecargadoRef.current = onRecargado; }, [onRecargado]);
  const panelF = useAbreCierra(400);
  const [abierta, setAbierta]             = useState<string | null>(null);
  const [abiertaCierra, setAbiertaCierra] = useState(false);
  const [globo, setGlobo]                 = useState<{ mk: string; top: number; left: number } | null>(null);
  const [globoCierra, setGloboCierra]     = useState(false);
  const [incpCorreo, setIncpCorreo]       = useSessionState("cruce_excepciones.incpCorreo", "");
  const [paymentMethod, setPaymentMethod] = useSessionState("cruce_excepciones.paymentMethod", "");
  const [payFrom, setPayFrom]             = useSessionState("cruce_excepciones.payFrom", "");
  const [payTo, setPayTo]                 = useSessionState("cruce_excepciones.payTo", "");
  const [regFrom, setRegFrom]             = useSessionState("cruce_excepciones.regFrom", "");
  const [regTo, setRegTo]                 = useSessionState("cruce_excepciones.regTo", "");
  const [methods, setMethods]             = useState<{ label: string; value: string }[]>([]);
  const [fetchError, setFetchError]       = useState<Aviso | null>(null);
  const [fetchNota, setFetchNota]         = useState("");
  const [edits, setEdits]                 = useState<Record<string, EditState>>({});
  const [rowActionError, setRowActionError] = useState<Record<string, Aviso | null>>({});
  const [savingKey, setSavingKey]         = useState<string | null>(null);
  const [discardOpen, setDiscardOpen]         = useState<Record<string, boolean>>({});
  const [discardCandidates, setDiscardCandidates] = useState<Record<string, string[]>>({});
  const [discardLoading, setDiscardLoading]   = useState<Record<string, boolean>>({});
  const [discardError, setDiscardError]       = useState<Record<string, Aviso | null>>({});
  const [discardMessage, setDiscardMessage]   = useState<Record<string, string>>({});
  const [discardingKey, setDiscardingKey]     = useState<string | null>(null);
  const [notes, setNotes]                     = useState<Record<string, NoteInfo>>({});
  const [noteEdits, setNoteEdits]             = useState<Record<string, string>>({});
  const [docEdits, setDocEdits]               = useState<Record<string, string>>({});
  const [docSaving, setDocSaving]             = useState<string | null>(null);
  const [docMessage, setDocMessage]           = useState<Record<string, string>>({});
  const [docError, setDocError]               = useState<Record<string, Aviso | null>>({});
  const [reabriendoKey, setReabriendoKey]     = useState<string | null>(null);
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

  const fetchNotes = useCallback(async (rows: ExcepcionRow[]) => {
    const keyMap = new Map<string, NoteKey>();
    for (const row of rows) {
      for (const k of noteKeysForRow(row)) keyMap.set(noteMapKey(k.fuente, k.clave), k);
    }
    if (keyMap.size === 0) { setNotes({}); return; }
    try {
      const res  = await fetch("/api/cruce/notes/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keys: [...keyMap.values()] }),
      });
      const json = await res.json();
      if (!res.ok) return;
      const map: Record<string, NoteInfo> = {};
      for (const n of (json.notes || []) as NoteInfo[]) map[noteMapKey(n.fuente, n.clave)] = n;
      setNotes(map);
    } catch {
      // Silencioso: las notas son informativas, no deben bloquear la vista de excepciones.
    }
  }, []);

  const fetchData = useCallback(async (currentPage = 1) => {
    if (abortControllerRef.current) abortControllerRef.current.abort();
    abortControllerRef.current = new AbortController();
    const signal = abortControllerRef.current.signal;

    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    const params = new URLSearchParams();
    if (search)          params.set("search", search);
    if (excepcionMotivo) params.set("excepcion_motivo", excepcionMotivo);
    if (incpCorreo)      params.set("incp_correo", incpCorreo);
    if (paymentMethod)   params.set("payment_method", paymentMethod);
    if (payFrom)         params.set("pay_from", payFrom);
    if (payTo)           params.set("pay_to", payTo);
    if (regFrom)         params.set("reg_from", regFrom);
    if (regTo)           params.set("reg_to", regTo);
    params.set("page", String(currentPage));

    try {
      const res  = await fetch(`/api/cruce/exceptions?${params}`, { signal });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudieron cargar las excepciones");
      setData(json.data || []);
      setTotal(json.count || 0);
      fetchNotes(json.data || []);
      cargarHistorial(json.data || []);
      onRecargadoRef.current?.();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  }, [search, excepcionMotivo, incpCorreo, paymentMethod, payFrom, payTo, regFrom, regTo, fetchNotes, cargarHistorial]);

  useImperativeHandle(ref, () => ({
    refresh: () => fetchData(page),
    descargar: (formato) => { if (formato === "excel") downloadExcel(); else downloadCSV(); },
  }));

  useEffect(() => {
    fetchMethods();
  }, [fetchMethods]);

  useEffect(() => {
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    searchTimeout.current = setTimeout(() => {
      setPage(1);
      fetchData(1);
    }, 400);
    return () => { if (searchTimeout.current) clearTimeout(searchTimeout.current); };
  }, [search, excepcionMotivo, incpCorreo, paymentMethod, payFrom, payTo, regFrom, regTo, fetchData]);

  const buildDownloadParams = () => {
    const params = new URLSearchParams();
    if (search)          params.set("search", search);
    if (excepcionMotivo) params.set("excepcion_motivo", excepcionMotivo);
    if (incpCorreo)      params.set("incp_correo", incpCorreo);
    if (paymentMethod)   params.set("payment_method", paymentMethod);
    if (payFrom)         params.set("pay_from", payFrom);
    if (payTo)           params.set("pay_to", payTo);
    if (regFrom)         params.set("reg_from", regFrom);
    if (regTo)           params.set("reg_to", regTo);
    return params;
  };

  const downloadExcel = async () => {
    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    try {
      const res  = await fetch(`/api/cruce/exceptions/download?${buildDownloadParams()}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      const allRows = json.data || [];
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros para acotar la búsqueda.");
      }
      const ws = XLSX.utils.json_to_sheet(allRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Excepciones");
      XLSX.writeFile(wb, `excepciones_cruce_${new Date().toISOString().slice(0, 10)}.xlsx`);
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
    try {
      const res  = await fetch(`/api/cruce/exceptions/download?${buildDownloadParams()}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros para acotar la búsqueda.");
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
      a.download = `excepciones_cruce_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  };

  const totalPages = Math.ceil(total / PAGE_SIZE);
  const groupedRows = useMemo(() => groupByIncpOrCorreo(data), [data]);

  const handlePage = (p: number) => {
    setPage(p);
    fetchData(p);
  };

  const fmt = (v: string | null) => v || "—";
  const fmtMonto = (v: number | null) =>
    v != null ? new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(v) : "—";

  const getEdit = (row: ExcepcionRow): EditState =>
    edits[row.matching_key] ?? {
      incp: row.incp ?? "",
      correo_2: row.correo_2 ?? "",
      nombre: row.nombre ?? "",
      metodo_de_pago: row.metodo_de_pago ?? "",
      ci: row.ci ?? "",
    };

  const setEdit = (matchingKey: string, field: keyof EditState, value: string, row: ExcepcionRow) => {
    setEdits((prev) => ({
      ...prev,
      [matchingKey]: { ...getEdit(row), ...prev[matchingKey], [field]: value },
    }));
  };

  const getNoteEdit = (row: ExcepcionRow): string => {
    if (noteEdits[row.matching_key] !== undefined) return noteEdits[row.matching_key];
    for (const k of noteKeysForRow(row)) {
      const existing = notes[noteMapKey(k.fuente, k.clave)];
      if (existing) return existing.comentario;
    }
    return "";
  };

  // Guarda el mismo comentario contra cada lookup aplicable a la fila (INCP y/o correo_*),
  // ya que la nota está asociada a la persona, no a la transacción puntual.
  const persistNote = async (row: ExcepcionRow) => {
    const comentario = getNoteEdit(row).trim();
    if (!comentario) return;
    const keys = noteKeysForRow(row);
    await Promise.all(
      keys.map((k) =>
        fetch("/api/cruce/notes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fuente: k.fuente, clave: k.clave, comentario }),
        }).catch(() => null)
      )
    );
  };

  // 🔵 Una escritura a la vez en toda la pestaña (pedido del 2/12/2026): guardar,
  // cerrar, identificar, descartar y corregir el documento se bloquean entre sí. El
  // ref frena el doble clic antes de que React pinte el botón apagado.
  const enCursoRef = useRef(false);
  const empezar = () => {
    if (enCursoRef.current) return false;
    enCursoRef.current = true;
    return true;
  };
  const soltar = () => { enCursoRef.current = false; };

  const handleSave = async (row: ExcepcionRow) => {
    const edit = getEdit(row);
    if (!empezar()) return;
    setSavingKey(row.matching_key);
    setRowActionError((prev) => ({ ...prev, [row.matching_key]: null }));
    try {
      const res = await fetch("/api/cruce/exceptions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          matching_key: row.matching_key,
          incp: edit.incp,
          correo_2: edit.correo_2,
          nombre: edit.nombre,
          metodo_de_pago: edit.metodo_de_pago,
          ci: edit.ci,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo guardar");
      await persistNote(row);
      // La fila pasa a `cruzado`, así que deja de pertenecer a esta pestaña — pero NO
      // se quita de golpe (§3): se queda marcada "recalculando…" con el valor ya
      // corregido a la vista y se va sola cuando el reproceso termina y refresca.
      // El motivo se limpia también acá porque la ruta lo borra al pasar a `cruzado`:
      // si no, la fila se queda a la vista con el badge de la excepción que acaba de
      // resolverse ("no hay INCP asignada") hasta que el refetch se la lleve.
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key
        ? { ...r, incp: edit.incp, correo_2: edit.correo_2, nombre: edit.nombre, metodo_de_pago: edit.metodo_de_pago, ci: edit.ci, estado_cruce: "cruzado", excepcion_motivo: null }
        : r));
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowActionError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      soltar();
      setSavingKey(null);
    }
  };

  const handleNoIdentificable = async (row: ExcepcionRow) => {
    if (!empezar()) return;
    setSavingKey(row.matching_key);
    setRowActionError((prev) => ({ ...prev, [row.matching_key]: null }));
    try {
      const res = await fetch("/api/cruce/exceptions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          matching_key: row.matching_key,
          no_identificable: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo guardar");
      await persistNote(row);
      // Un pago que no se logra identificar vive en Excepciones y no sale (§4), así
      // que la fila se queda: solo pasa a su presentación de solo consulta.
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key
        ? { ...r, estado_cruce: "no_identificable" }
        : r));
    } catch (err) {
      setRowActionError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      soltar();
      setSavingKey(null);
    }
  };

  // "Identificar": revierte el cierre a mano y devuelve la fila al trabajo. No sale
  // de Excepciones (`pendiente` también vive acá), así que el contador no se mueve;
  // lo que cambia es que vuelve a ser editable.
  const handleReabrir = async (row: ExcepcionRow) => {
    if (!empezar()) return;
    setReabriendoKey(row.matching_key);
    setRowActionError((prev) => ({ ...prev, [row.matching_key]: null }));
    try {
      const res = await fetch("/api/cruce/exceptions/reabrir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matching_key: row.matching_key }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo identificar el pago");
      setAbierta(null);
      // INCP, Correo(2) y el motivo se conservan tal cual (los conserva también la
      // ruta): la fila vuelve al trabajo con lo que ya se sabía a la vista.
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key
        ? { ...r, estado_cruce: "pendiente" }
        : r));
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowActionError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      soltar();
      setReabriendoKey(null);
    }
  };

  const toggleDiscardPanel = async (row: ExcepcionRow) => {
    const key = row.matching_key;
    const willOpen = !discardOpen[key];
    setDiscardOpen((prev) => ({ ...prev, [key]: willOpen }));
    if (willOpen && !discardCandidates[key]) {
      setDiscardLoading((prev) => ({ ...prev, [key]: true }));
      setDiscardError((prev) => ({ ...prev, [key]: null }));
      try {
        const res = await fetch(`/api/cruce/exceptions/incp-candidates?identification=${encodeURIComponent(row.identification)}`);
        const json = await res.json();
        if (!res.ok) throw errorDeRespuesta(res, json, "No se pudieron cargar los candidatos");
        setDiscardCandidates((prev) => ({ ...prev, [key]: json.candidates || [] }));
      } catch (err) {
        setDiscardError((prev) => ({ ...prev, [key]: avisoDe(err) }));
      } finally {
        setDiscardLoading((prev) => ({ ...prev, [key]: false }));
      }
    }
  };

  const handleDiscardCandidate = async (row: ExcepcionRow, candidate: string) => {
    const key = row.matching_key;
    if (!empezar()) return;
    setDiscardingKey(`${key}:${candidate}`);
    setDiscardError((prev) => ({ ...prev, [key]: null }));
    try {
      const res = await fetch("/api/cruce/exceptions/discard-incp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identification: row.identification, id_inscripcion_excluido: candidate }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descartar el número");
      setDiscardCandidates((prev) => ({ ...prev, [key]: (prev[key] || []).filter((c) => c !== candidate) }));
      setDiscardMessage((prev) => ({ ...prev, [key]: "Se descartó este número. La fila se actualiza sola al terminar el recálculo." }));
      // §3: era uno de los 3 huecos — el descarte se guardaba y no pasaba nada más
      // hasta la corrida del día siguiente. Es una acción sobre UN pago, así que va
      // en modo puntual (spec "Reproceso de un solo pago", 2026-08-02).
      fireTrigger(key, { matchingKey: key });
    } catch (err) {
      setDiscardError((prev) => ({ ...prev, [key]: avisoDe(err) }));
    } finally {
      soltar();
      setDiscardingKey(null);
    }
  };

  // El pipeline corre 1 vez al día; corregir el documento debe poder
  // reprocesarse de inmediato en vez de esperar al cron (spec §6).
  const { fireTrigger, reprocesoBadge, isRecalculando, marcaFila } = useReproceso(() => fetchData(page));

  const handleSaveDocumento = async (row: ExcepcionRow) => {
    const nuevo = (docEdits[row.matching_key] ?? row.identification).trim();
    if (!nuevo || nuevo === row.identification) return;
    if (!empezar()) return;
    setDocSaving(row.matching_key);
    setDocError((prev) => ({ ...prev, [row.matching_key]: null }));
    setDocMessage((prev) => ({ ...prev, [row.matching_key]: "" }));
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
      // La fila de cruce_cartera conserva a propósito el documento viejo (es la señal
      // que usa matching-test para saber que hay que volver a cruzar), así que al
      // recargar la vista se volverá a ver el anterior hasta que el pipeline reprocese.
      setDocMessage((prev) => ({ ...prev, [row.matching_key]: "Documento corregido. Se aplicará al terminar el recálculo." }));
      // Acción sobre UN pago → reproceso puntual.
      fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setDocError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      soltar();
      setDocSaving(null);
    }
  };

  const ocupado = savingKey !== null || docSaving !== null || reabriendoKey !== null || discardingKey !== null;
  const ESPERA = "Espera a que termine el otro guardado";

  // ── Rediseño (lienzo «4 · Identificación», Ident-C) ─────────────────────────
  const SVG = { fill: "none", stroke: "currentColor", strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  const EQUIS = <svg width="12" height="12" viewBox="0 0 24 24" strokeWidth={2.2} {...SVG}><path d="M6 6l12 12M18 6 6 18" /></svg>;
  const CHECK = <svg width="14" height="14" viewBox="0 0 24 24" strokeWidth={2.6} {...SVG}><path d="M20 6 9 17l-5-5" /></svg>;

  const [titulo, que] = BANDEJA_TEXTO[motivo] ?? [MOTIVO_LABEL[motivo] ?? motivo, ""];

  const nomMedio = (v: string) => methods.find((m) => m.value === v)?.label ?? v;
  const activos: { txt: string; quitar: () => void }[] = [];
  if (paymentMethod) activos.push({ txt: `Medio de pago: ${nomMedio(paymentMethod)}`, quitar: () => { setPaymentMethod(""); setPage(1); } });
  if (incpCorreo) activos.push({ txt: `INCP o Correo(2): ${incpCorreo}`, quitar: () => { setIncpCorreo(""); setPage(1); } });
  if (payFrom || payTo) activos.push({ txt: `Pago ${payFrom ? `desde ${payFrom} ` : ""}${payTo ? `hasta ${payTo}` : ""}`, quitar: () => { setPayFrom(""); setPayTo(""); setPage(1); } });
  if (regFrom || regTo) activos.push({ txt: `Ingreso ${regFrom ? `desde ${regFrom} ` : ""}${regTo ? `hasta ${regTo}` : ""}`, quitar: () => { setRegFrom(""); setRegTo(""); setPage(1); } });
  const limpiar = () => { setIncpCorreo(""); setPaymentMethod(""); setPayFrom(""); setPayTo(""); setRegFrom(""); setRegTo(""); setPage(1); };

  const desde = Math.max(1, Math.min(page - 2, Math.max(1, totalPages - 4)));
  const paginas = Array.from({ length: Math.min(5, Math.max(totalPages, 1)) }, (_, i) => desde + i).filter((n) => n <= Math.max(totalPages, 1));

  // El panel de la fila (Resolver / Identificar): uno a la vez, y cierra animado.
  const alternarPanelFila = (row: ExcepcionRow) => {
    const mk = row.matching_key;
    if (abierta === mk && !abiertaCierra) {
      setAbiertaCierra(true);
      setTimeout(() => { setAbierta((a) => (a === mk ? null : a)); setAbiertaCierra(false); }, 400);
      return;
    }
    setAbierta(mk);
    setAbiertaCierra(false);
    // Los candidatos del cruce ambiguo se piden al abrir: es lo primero que se mira.
    if (row.excepcion_motivo === "cruce_ambiguo" && row.estado_cruce !== "no_identificable" && !discardOpen[mk]) toggleDiscardPanel(row);
  };

  const abrirGlobo = (mk: string, el: HTMLElement) => {
    if (globo?.mk === mk && !globoCierra) { cerrarGlobo(); return; }
    const r = el.getBoundingClientRect();
    setGlobo({ mk, top: r.bottom, left: Math.max(12, Math.min(r.left, window.innerWidth - 340)) });
    setGloboCierra(false);
  };
  const cerrarGlobo = () => {
    if (!globo) return;
    const mk = globo.mk;
    setGloboCierra(true);
    setTimeout(() => { setGlobo((g) => (g?.mk === mk ? null : g)); setGloboCierra(false); }, 300);
  };

  return (
    <>
      <div className="sub"><h2>{titulo}</h2>{que && <p>{que}</p>}</div>
      <div className="barra">
        <label className="buscar">
          <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span className="sr">Buscar</span>
          <input type="search" placeholder="Documento, código, correo o VAL" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <button className={`btn2 ${activos.length || panelF.abierto ? "activo" : ""}`} type="button" onClick={() => panelF.alternar()} aria-expanded={panelF.abierto}>
          <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M4 6h16M7 12h10M10 18h4" /></svg>
          Filtros
          {activos.length > 0 && <span className="cuenta">{activos.length}</span>}
        </button>
      </div>

      {panelF.abierto && (
        <div className={`fpanel ${panelF.cierra ? "cierra" : ""}`}>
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
            <span className="fl">INCP o Correo(2)</span>
            <div className="rango"><input type="search" placeholder="Lo que tenga escrito" value={incpCorreo} onChange={(e) => setIncpCorreo(e.target.value)} style={{ minWidth: 240 }} /></div>
          </div>
          <div className="fg">
            <span className="fl">Fecha de pago</span>
            <div className="rango">
              <label>Desde <input type="date" value={payFrom} onChange={(e) => { setPayFrom(e.target.value); setPage(1); }} /></label>
              <label>hasta <input type="date" value={payTo} onChange={(e) => { setPayTo(e.target.value); setPage(1); }} /></label>
            </div>
          </div>
          <div className="fg">
            <span className="fl">Fecha de ingreso</span>
            <div className="rango">
              <label>Desde <input type="date" value={regFrom} onChange={(e) => { setRegFrom(e.target.value); setPage(1); }} /></label>
              <label>hasta <input type="date" value={regTo} onChange={(e) => { setRegTo(e.target.value); setPage(1); }} /></label>
            </div>
          </div>
          <div className="fpie">
            {activos.length > 0 && <button className="limpiar" type="button" onClick={limpiar}>Limpiar filtros</button>}
            <button className="btnP" type="button" onClick={() => panelF.alternar()}>Ver {total.toLocaleString("es-CO")} pagos</button>
          </div>
        </div>
      )}
      {!panelF.abierto && activos.length > 0 && (
        <div className="activos">
          {activos.map((a) => (
            <button key={a.txt} type="button" className="act" onClick={a.quitar} aria-label={`Quitar ${a.txt}`}>{a.txt}{EQUIS}</button>
          ))}
          <button className="limpiar" type="button" onClick={limpiar}>Limpiar filtros</button>
        </div>
      )}

      {reprocesoBadge}
      <AvisoError aviso={fetchError} onCerrar={() => setFetchError(null)} className="" />
      {fetchNota && <p className="aviso-n">{fetchNota}</p>}

      <div className="tabla" ref={tableContainerRef}>
        <div className="tr grupo"><span className="g1">Lo que dice el pago</span><span className="g2">A quién se cruzó</span></div>
        <div className="tr th">
          <span>Documento</span><span>Fecha pago</span><span>Código 1</span><span>Código 2</span><span>Correo</span><span>Medio</span><span>Programa</span><span>Teléfono</span><span>Matrícula</span><span>INCP</span><span>Correo(2)</span><span>Nombre</span><span>Método</span><span>CI</span><span>Cruce</span><span>Excepción</span><span className="acc">Acciones</span>
        </div>
        <div className="cuerpo" key={page}>
          {loading && data.length === 0 && Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="tr cargando">{Array.from({ length: 16 }).map((_, j) => <span key={j} />)}<span className="acc" /></div>
          ))}
          {groupedRows.map(({ row, grouped }) => {
            const mk           = row.matching_key;
            const edit         = getEdit(row);
            const saving       = savingKey === mk;
            const rowErr       = rowActionError[mk];
            const isDiscrepante = row.excepcion_motivo === "cruce_discrepante";
            const isSinIdentificarPagador = row.excepcion_motivo === "sin_identificar_pagador";
            const isCruceUnico = row.excepcion_motivo === "cruce_unico";
            const isPendienteAsignarIncp = row.excepcion_motivo === "pendiente_asignar_incp";
            // Cerrada a mano ("No se puede identificar"): solo consulta; guardar encima la reabriría.
            const isResuelta   = row.estado_cruce === "no_identificable";
            // Corregida hace un momento: sigue en pantalla, marcada, hasta que el
            // recálculo termine y el refetch se la lleve.
            const recalculando = isRecalculando(mk);
            const yaCorregida  = recalculando && row.estado_cruce === "cruzado";
            const soloLectura  = isResuelta || yaCorregida;
            const docValue     = docEdits[mk] ?? row.identification;
            const docChanged   = docValue.trim() !== "" && docValue.trim() !== row.identification;
            const savingDoc    = docSaving === mk;
            const notasFila    = noteKeysForRow(row).map((k) => ({ k, n: notes[noteMapKey(k.fuente, k.clave)] })).filter((x) => x.n);
            const panelAbierto = abierta === mk;
            return (
              <Fragment key={mk}>
                <div className={`tr fila ${grouped ? "grupoAmb" : ""}`}>
                  <span className="docc">
                    <span className="docw">
                      <input className="inp" aria-label="Documento" placeholder="Documento" value={docValue} disabled={savingDoc}
                        onChange={(e) => setDocEdits((prev) => ({ ...prev, [mk]: e.target.value }))} />
                      {docChanged && (
                        <button className="okdoc" type="button" onClick={() => handleSaveDocumento(row)} disabled={ocupado}
                          aria-label="Guardar corrección de documento" title={ocupado && !savingDoc ? ESPERA : "Guardar corrección de documento"}>{CHECK}</button>
                      )}
                    </span>
                    <DocumentHistoryHint estilo="chips" matchingKey={mk} documento={row.identification} correcciones={correcciones}
                      onSugerencia={(doc) => setDocEdits((prev) => ({ ...prev, [mk]: doc }))} />
                    {docMessage[mk] && <span className="docmsg">{docMessage[mk]}</span>}
                    <AvisoError aviso={docError[mk]} onCerrar={() => setDocError((prev) => ({ ...prev, [mk]: null }))} compacto />
                  </span>
                  <span className="num">{fmt(row.payment_date)}</span>
                  <span className="mono"><span className="trunc" title={row.transaction_code_1 ?? ""}>{fmt(row.transaction_code_1)}</span></span>
                  <span className="mono"><span className="trunc" title={row.transaction_code_2 ?? ""}>{fmt(row.transaction_code_2)}</span></span>
                  <span><span className="trunc" title={row.email ?? ""}>{fmt(row.email)}</span></span>
                  <span><span className="trunc" title={row.payment_method ?? ""}>{fmt(row.payment_method)}</span></span>
                  <span className="mono"><span className="trunc" title={row.program ?? ""}>{fmt(row.program)}</span></span>
                  <span className="num">{fmt(row.phone)}</span>
                  <span className="num">{fmtMonto(row.payment_amount)}</span>
                  <span>
                    {soloLectura ? <span className="mono">{fmt(row.incp)}</span> : (
                      <input className="inp" aria-label="INCP" placeholder="INCP" value={edit.incp} disabled={saving}
                        title={isDiscrepante ? "Discrepa con Correo(2)" : isCruceUnico ? "Sin INCP identificado" : isPendienteAsignarIncp ? "Correo/nombre registrado, falta que el equipo asigne el INCP" : undefined}
                        onChange={(e) => setEdit(mk, "incp", e.target.value, row)} />
                    )}
                  </span>
                  <span>
                    {soloLectura ? <span className="mono">{fmt(row.correo_2)}</span> : (
                      <input className="inp" aria-label="Correo(2)" placeholder="Correo(2)" value={edit.correo_2} disabled={saving}
                        title={isDiscrepante ? "Discrepa con INCP" : undefined}
                        onChange={(e) => setEdit(mk, "correo_2", e.target.value, row)} />
                    )}
                  </span>
                  <span>
                    {isSinIdentificarPagador && !soloLectura
                      ? <input className="inp" aria-label="Nombre" placeholder="Nombre" value={edit.nombre} disabled={saving} onChange={(e) => setEdit(mk, "nombre", e.target.value, row)} />
                      : <span className="trunc" title={row.nombre ?? ""}>{fmt(row.nombre)}</span>}
                  </span>
                  <span>
                    {isSinIdentificarPagador && !soloLectura
                      ? <input className="inp" aria-label="Método" placeholder="Método" value={edit.metodo_de_pago} disabled={saving} onChange={(e) => setEdit(mk, "metodo_de_pago", e.target.value, row)} />
                      : fmt(row.metodo_de_pago)}
                  </span>
                  <span className="mono">
                    {isSinIdentificarPagador && !soloLectura
                      ? <input className="inp" aria-label="CI" placeholder="CI" value={edit.ci} disabled={saving} onChange={(e) => setEdit(mk, "ci", e.target.value, row)} />
                      : fmt(row.ci)}
                  </span>
                  <span><span className="trunc" title={row.cruce ?? ""}>{fmt(row.cruce)}</span></span>
                  <span className="excc">
                    {yaCorregida ? (
                      <span className="mot rec"><i />Recalculando</span>
                    ) : isResuelta ? (
                      <>
                        <span className="mot cerr"><i />No identificado</span>
                        {row.excepcion_motivo && <span className="motOrig">{MOTIVO_LABEL[row.excepcion_motivo] ?? row.excepcion_motivo}</span>}
                      </>
                    ) : (
                      <span className="mot"><i />{row.excepcion_motivo ? MOTIVO_LABEL[row.excepcion_motivo] ?? row.excepcion_motivo : "—"}</span>
                    )}
                    {notasFila.length > 0 && (
                      <span className="notaW" onMouseLeave={() => { if (globo?.mk === mk) cerrarGlobo(); }}>
                        <button type="button" className={`notaR ${globo?.mk === mk && !globoCierra ? "on" : ""}`} onClick={(e) => abrirGlobo(mk, e.currentTarget)} aria-expanded={globo?.mk === mk}>
                          <svg width="13" height="13" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
                          Nota
                        </button>
                        {globo?.mk === mk && (
                          <span className={`globoW ${globoCierra ? "cierra" : ""}`} style={{ top: globo.top, left: globo.left }} role="status">
                            <span className="globo">
                              <span className="globoT">Nota de esta persona</span>
                              {notasFila.map(({ k, n }) => (
                                <Fragment key={k.fuente}>
                                  <span className="globoX">{n!.comentario}</span>
                                  <span className="globoF">{NOTA_FUENTE_LABEL[k.fuente] ?? "Nota"}</span>
                                </Fragment>
                              ))}
                            </span>
                          </span>
                        )}
                      </span>
                    )}
                    {marcaFila(mk)}
                  </span>
                  <span className="acc">
                    {yaCorregida ? null : isResuelta ? (
                      <button className="ver" type="button" onClick={() => alternarPanelFila(row)} disabled={reabriendoKey === mk} aria-expanded={panelAbierto}>
                        {panelAbierto && !abiertaCierra ? "Cancelar" : "Identificar"}
                      </button>
                    ) : (
                      <button className="resolver" type="button" onClick={() => alternarPanelFila(row)} aria-expanded={panelAbierto}>
                        Resolver
                        <svg className={`flecha ${panelAbierto && !abiertaCierra ? "gira" : ""}`} width="12" height="12" viewBox="0 0 24 24" strokeWidth={2.2} {...SVG}><path d="m6 9 6 6 6-6" /></svg>
                      </button>
                    )}
                  </span>
                </div>

                {panelAbierto && (
                  <div className={`panel ${abiertaCierra ? "cierra" : ""}`}>
                    {isResuelta ? (
                      <div className="bl ancho">
                        <span className="bt">Identificar este pago</span>
                        <p className="txt">Se va a revertir la decisión de quien marcó este pago como no identificado. Vuelve a ser editable, conservando su INCP, su Correo(2) y su motivo.</p>
                        {/* Mientras está sin identificar el pago NO se sella. Apenas quede
                            `cruzado` entra a contar la ventana normal. */}
                        <p className="txt ojo">Si queda identificado y no se aplica hoy a una cuota, la corrida de mañana lo sella y después no se puede aplicar ni a mano.</p>
                        <div className="fil">
                          <button className="mini pri" type="button" onClick={() => handleReabrir(row)} disabled={ocupado}
                            title={ocupado && reabriendoKey !== mk ? ESPERA : undefined}>
                            {reabriendoKey === mk ? "Identificando…" : "Sí, identificar"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {notasFila.length > 0 && (
                          <div className="bl ancho">
                            <span className="bt">Nota de esta persona</span>
                            {notasFila.map(({ k, n }) => (
                              <p key={k.fuente} className="notaC">{n!.comentario} <span className="notaG">· {NOTA_FUENTE_LABEL[k.fuente] ?? "Nota"} · vale para la persona, no solo para este pago</span></p>
                            ))}
                          </div>
                        )}
                        <div className="bl">
                          <span className="bt">Guardar lo que escribiste</span>
                          <div className="fil">
                            <button className="mini pri" type="button" onClick={() => handleSave(row)} disabled={ocupado} title={ocupado && !saving ? ESPERA : undefined}>
                              {saving ? "Guardando…" : "Guardar corrección"}
                            </button>
                          </div>
                        </div>
                        {row.excepcion_motivo === "cruce_ambiguo" && (
                          <div className="bl">
                            <span className="bt">¿Cuál número NO es de esta persona?</span>
                            <div className="fil">
                              {discardLoading[mk] ? (
                                <span className="txt">Cargando candidatos…</span>
                              ) : (discardCandidates[mk]?.length ?? 0) >= 2 ? (
                                discardCandidates[mk]!.map((c) => {
                                  const dKey = `${mk}:${c}`;
                                  return (
                                    <button key={c} className="mini" type="button" onClick={() => handleDiscardCandidate(row, c)} disabled={ocupado}
                                      title={ocupado && discardingKey !== dKey ? ESPERA : undefined}>
                                      {discardingKey === dKey ? "Descartando…" : `Descartar ${c}`}
                                    </button>
                                  );
                                })
                              ) : discardCandidates[mk] ? (
                                <span className="txt">No hay más de un candidato INCP activo para este documento: la ambigüedad no es de tipo INCP.</span>
                              ) : null}
                            </div>
                            {discardMessage[mk] && <span className="docmsg">{discardMessage[mk]}</span>}
                            <AvisoError aviso={discardError[mk]} onCerrar={() => setDiscardError((prev) => ({ ...prev, [mk]: null }))} className="" />
                          </div>
                        )}
                        <div className="bl">
                          <span className="bt">{notasFila.length ? "Cambiar la nota de esta persona" : "Nota sobre esta persona (opcional)"}</span>
                          <div className="fil">
                            <input className="nota" placeholder="Ej.: paga por su hija, inscripción 5120" value={getNoteEdit(row)} disabled={saving}
                              onChange={(e) => setNoteEdits((prev) => ({ ...prev, [mk]: e.target.value }))} />
                            <button className="mini" type="button" onClick={() => handleNoIdentificable(row)} disabled={ocupado} title={ocupado && !saving ? ESPERA : undefined}>
                              No se puede identificar
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                    {rowErr && (
                      <div className="aviso">
                        <AvisoError aviso={rowErr} onCerrar={() => setRowActionError((prev) => ({ ...prev, [mk]: null }))} className="" />
                      </div>
                    )}
                  </div>
                )}
                {!panelAbierto && rowErr && (
                  <div className="panel">
                    <div className="aviso"><AvisoError aviso={rowErr} onCerrar={() => setRowActionError((prev) => ({ ...prev, [mk]: null }))} className="" /></div>
                  </div>
                )}
              </Fragment>
            );
          })}
          {!loading && data.length === 0 && <p className="vacio">Esta bandeja está vacía. Todo identificado.</p>}
        </div>
      </div>

      <div className="pie2">
        <span className="num"><b>{total.toLocaleString("es-CO")}</b> excepciones · página {page} de {Math.max(totalPages, 1)}</span>
        <div className="pager" role="group" aria-label="Páginas">
          <button type="button" onClick={() => handlePage(1)} disabled={page === 1} aria-label="Primera página">«</button>
          <button type="button" onClick={() => handlePage(page - 1)} disabled={page === 1} aria-label="Página anterior">‹</button>
          {paginas.map((n) => <button key={n} type="button" className={n === page ? "on" : ""} onClick={() => handlePage(n)}>{n}</button>)}
          <button type="button" onClick={() => handlePage(page + 1)} disabled={page >= totalPages} aria-label="Página siguiente">›</button>
          <button type="button" onClick={() => handlePage(totalPages)} disabled={page >= totalPages} aria-label="Última página">»</button>
        </div>
      </div>
    </>
  );
});
export default CruceExcepcionesView;
