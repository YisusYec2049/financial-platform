"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import * as XLSX from "xlsx";
import { useSessionState } from "@/lib/useSessionState";
import { useReproceso } from "@/lib/useReproceso";
import { useAbreCierra } from "@/lib/useAbreCierra";
import "@/styles/rediseno/identificacion.css";
import AvisoError from "@/components/AvisoError";
import { avisoDe, errorDeRespuesta, type Aviso } from "@/lib/aviso";
import CruceExcepcionesView, { type CruceExcepcionesViewRef } from "@/components/CruceExcepcionesView";

type TriggerStatus = "idle" | "arrancando" | "running" | "done";

/** Cuántas consultas de estado seguidas pueden fallar antes de avisar (4 s cada una). */
const FALLOS_ANTES_DE_AVISAR = 3;
/** Tope duro del seguimiento: la cadena con Drive tarda 2-5 min; con una corrida encolada encima, más. */
const SEGUIMIENTO_MAX_MS = 15 * 60 * 1000;

const AVISO_SEGUIMIENTO: Aviso = {
  origen: "conexion", titulo: "Perdimos el seguimiento de la actualización",
  que: "La actualización sí arrancó y puede seguir corriendo. Lo que se cortó fue la conexión para saber cuándo termina.",
  hacer: "No la vuelvas a apretar. La pantalla sigue preguntando sola; si en unos minutos no cambia, recarga la página.",
  guardado: true,
};

function avisoDeSalida(exitCode: number): Aviso {
  // 🔴 3 es el freno a propósito de sync_cartera.py: un archivo de cruce ilegible,
  // NINGÚN pago procesado (Invariantes 6.8). No se averigua cuál: el pipeline ya lo
  // anotó y sale en Cargar archivos.
  if (exitCode === 3) return {
    origen: "archivo", titulo: "La actualización se frenó: un archivo no se pudo leer",
    que: "Ningún pago se procesó. Lo que ves sigue siendo la corrida anterior.",
    hacer: "Ve a «Cargar archivos», quita el archivo en rojo y sube el correcto. Después vuelve a actualizar.",
    guardado: false,
  };
  return {
    origen: "servidor", titulo: "La actualización terminó con errores",
    que: "Puede que parte de los datos no se haya actualizado.",
    hacer: `Vuelve a intentarlo en un minuto. Si se repite, avisa con una captura (salida ${exitCode}).`,
    guardado: null,
  };
}

/**
 * "Actualizar cruce": se bloquea y gira hasta que la corrida termina (pedido del 2/12/2026).
 * 🔴 Una consulta de estado fallida YA NO corta el seguimiento: hasta el 2/12 un solo
 * tropiezo de red apagaba el botón como si nada, y la persona volvía a apretar con la
 * corrida todavía en marcha (Deuda Técnica #7). Ahora tolera tres seguidos, después
 * avisa *sin* soltar el botón, y sigue preguntando hasta el tope.
 */
function TriggerCruceButton({ onDone, onAviso }: { onDone: () => void; onAviso: (a: Aviso | null) => void }) {
  const [status, setStatus]   = useState<TriggerStatus>("idle");
  const [message, setMessage] = useState("");
  const pollRef               = useRef<ReturnType<typeof setInterval> | null>(null);
  const fallosRef             = useRef(0);
  const inicioRef             = useRef(0);
  const enCursoRef            = useRef(false);
  // La vista los pasa como funciones nuevas en cada render: por ref, para que el
  // intervalo y el re-enganche al montar no se rearmen con cada pintada.
  const onDoneRef             = useRef(onDone);
  const onAvisoRef            = useRef(onAviso);
  useEffect(() => { onDoneRef.current = onDone; onAvisoRef.current = onAviso; });

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const terminar = useCallback(() => {
    stopPolling();
    enCursoRef.current = false;
  }, [stopPolling]);

  const startPolling = useCallback(() => {
    stopPolling();
    fallosRef.current = 0;
    inicioRef.current = Date.now();
    pollRef.current = setInterval(async () => {
      if (Date.now() - inicioRef.current > SEGUIMIENTO_MAX_MS) {
        terminar();
        setStatus("idle");
        onDoneRef.current();
        return;
      }
      try {
        const res  = await fetch("/api/cruce/trigger/status");
        const json = await res.json();
        if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo consultar el estado");
        if (fallosRef.current >= FALLOS_ANTES_DE_AVISAR) onAvisoRef.current(null);
        fallosRef.current = 0;

        if (json.status === "done") {
          terminar();
          if (json.exit_code === 0) {
            setStatus("done");
            setMessage("Cruce actualizado");
            setTimeout(() => { setStatus("idle"); setMessage(""); }, 4000);
          } else {
            setStatus("idle");
            onAvisoRef.current(avisoDeSalida(Number(json.exit_code)));
          }
          onDoneRef.current();
        }
      } catch {
        fallosRef.current += 1;
        if (fallosRef.current === FALLOS_ANTES_DE_AVISAR) onAvisoRef.current(AVISO_SEGUIMIENTO);
      }
    }, 4000);
  }, [stopPolling, terminar]);

  // Al volver a la pantalla con una corrida en marcha, el botón se re-engancha en vez
  // de ofrecerse para apretarlo otra vez.
  useEffect(() => {
    (async () => {
      try {
        const res  = await fetch("/api/cruce/trigger/status");
        const json = await res.json();
        if (res.ok && json.status === "running" && !enCursoRef.current) {
          enCursoRef.current = true;
          setStatus("running");
          startPolling();
        }
      } catch { /* sin estado: el botón queda disponible */ }
    })();
  }, [startPolling]);

  const handleClick = async () => {
    if (enCursoRef.current) return;
    enCursoRef.current = true;
    setStatus("arrancando");
    setMessage("");
    onAvisoRef.current(null);
    try {
      const statusRes  = await fetch("/api/cruce/trigger/status");
      const statusJson = await statusRes.json().catch(() => null);
      if (statusJson?.status !== "running") {
        const res  = await fetch("/api/cruce/trigger", { method: "POST" });
        const json = await res.json();
        if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo iniciar la actualización");
      }
      setStatus("running");
      startPolling();
    } catch (err) {
      enCursoRef.current = false;
      setStatus("idle");
      const a = avisoDe(err);
      // Sin respuesta del todo (TypeError) la orden ni salió de este computador.
      onAvisoRef.current(a.origen === "conexion" ? { ...a, titulo: "No hubo conexión para enviar la orden", que: "No se actualizó nada." } : a);
    }
  };

  const ocupado = status === "arrancando" || status === "running";
  return (
    <>
      {message && <span className="okmsg" role="status">{message}</span>}
      <button
        type="button"
        onClick={handleClick}
        disabled={ocupado}
        aria-disabled={ocupado}
        title={ocupado ? "Espera a que termine la actualización" : "Trae los archivos nuevos y vuelve a cruzar"}
        className={`btn2 gira-h ${ocupado ? "ocupado" : ""}`}
      >
        <svg className={ocupado ? "giro" : ""} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4" /><path d="M21 3v6h-6" /></svg>
        {status === "arrancando" ? "Enviando la orden…" : status === "running" ? "Actualizando cruce…" : "Actualizar cruce"}
      </button>
    </>
  );
}

/**
 * Las 3 columnas que la ruta agrega y que NO son columnas de `cruce_cartera`. Van al
 * frente con nombre legible, y las crudas salen del spread — si no, el archivo
 * llevaría "Pago compartido" y "compartido" con el mismo dato, que es el defecto que
 * ya se corrigió con `incp` (5/8), `ci` (6/8) y `payment_time` (11/8).
 *
 * `identification`, `incp` y `payment_amount` **ya vienen repartidos por persona**
 * desde la ruta: por eso sumar la columna del monto da el total real y no cuenta el
 * pago entero por cada renglón.
 */
function conColumnasDeRenglon(rows: Record<string, unknown>[]) {
  return rows.map((row) => {
    const r = { ...row };
    for (const k of ["compartido", "titular", "renglon_id", "principal"]) delete r[k];
    return {
      "Pago compartido": row.compartido ? "Sí" : "",
      "Titular del renglón": row.titular ?? "",
      ...r,
    };
  });
}

function buildXlsx(rows: Record<string, unknown>[], filename: string, sheetName: string) {
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, filename);
}

function buildCsv(rows: Record<string, unknown>[], filename: string) {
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
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

type CruceRow = {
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
  // "Pago compartido": la misma plata contada por persona. Un pago que pagó cuotas
  // de dos personas sale como DOS renglones — mismo `matching_key`, distinto
  // documento, nombre, INCP y monto. Lo resuelve el servidor (`lib/pagoCompartido`);
  // acá solo se pinta. `renglon_id` es lo único único por fila: `matching_key` deja
  // de serlo, así que es el que va como `key` de React.
  renglon_id: string;
  compartido: boolean;
  titular: string | null;
  /** El renglón del pagador, el único que corresponde a la fila de `cruce_cartera`
   *  y por tanto el único editable. */
  principal: boolean;
};

/**
 * El PATCH escribe los cinco campos COMO BLOQUE: lo que no venga en el cuerpo se guarda
 * como `null`. Por eso el formulario arranca con los valores actuales de la fila y los manda
 * todos, aunque aquí solo se editen INCP y Correo(2) — mandar solo el INCP borraría
 * `nombre`/`metodo_de_pago`/`ci` (los datos del pagador de WOMPI), y no se recuperan solos:
 * al quedar la fila `corregido_manual`, la re-evaluación de WOMPI del pipeline la salta.
 */
type EditState = { incp: string; correo_2: string; nombre: string; metodo_de_pago: string; ci: string };

/** Las carpetas de excepción, en el orden de la bandeja. Los valores son `excepcion_motivo`. */
const MOTIVOS_BANDEJA: [string, string][] = [
  ["sin_cruce", "Sin cruce"],
  ["cruce_ambiguo", "Cruce ambiguo"],
  ["cruce_discrepante", "Discrepante"],
  ["sin_identificar_pagador", "Pagador sin identificar"],
  ["cruce_unico", "Solo Correo(2)"],
  ["pendiente_asignar_incp", "Falta asignar INCP"],
];

export default function CruceView() {
  // La carpeta de la bandeja: "todas" (las cruzadas) o "exc:<motivo>" ("exc:" = todas
  // las excepciones, "exc:no_identificable" = las cerradas a mano).
  const [bandeja, setBandeja]             = useSessionState("cruce.bandeja", "exc:");
  const tab: "todas" | "excepciones"      = bandeja === "todas" ? "todas" : "excepciones";
  const motivoExc                         = bandeja.startsWith("exc:") ? bandeja.slice(4) : "";
  const [conteos, setConteos]             = useState<Record<string, number> | null>(null);
  const [data, setData]                   = useState<CruceRow[]>([]);
  const [total, setTotal]                 = useState(0);
  const [page, setPage]                   = useState(1);
  const [loading, setLoading]             = useState(false);
  const [search, setSearch]               = useSessionState("cruce.search", "");
  const [paymentMethod, setPaymentMethod] = useSessionState("cruce.paymentMethod", "");
  const [payFrom, setPayFrom]             = useSessionState("cruce.payFrom", "");
  const [payTo, setPayTo]                 = useSessionState("cruce.payTo", "");
  const [regFrom, setRegFrom]             = useSessionState("cruce.regFrom", "");
  const [regTo, setRegTo]                 = useSessionState("cruce.regTo", "");
  const [sinCrucePreventiva, setSinCrucePreventiva] = useSessionState("cruce.sinCrucePreventiva", false);
  const [wompiTipo, setWompiTipo]         = useSessionState("cruce.wompiTipo", "");
  const [methods, setMethods]             = useState<{ label: string; value: string }[]>([]);
  const [fetchError, setFetchError]       = useState<Aviso | null>(null);
  const [fetchNota, setFetchNota]         = useState("");
  const [avisoCruce, setAvisoCruce]       = useState<Aviso | null>(null);
  const dl                                = useAbreCierra(300);
  const wompiDl                           = useAbreCierra(300);
  const panel                             = useAbreCierra(400);
  const [edits, setEdits]                 = useState<Record<string, EditState>>({});
  const [savingKey, setSavingKey]         = useState<string | null>(null);
  const guardandoRef                      = useRef(false);
  const [rowMessage, setRowMessage]       = useState<Record<string, string>>({});
  const [rowError, setRowError]           = useState<Record<string, Aviso | null>>({});
  const searchTimeout                     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef                = useRef<AbortController | null>(null);
  const tableContainerRef                 = useRef<HTMLDivElement>(null);
  const excepcionesRef                    = useRef<CruceExcepcionesViewRef>(null);
  const dropdownRef                       = useRef<HTMLDivElement>(null);
  const wompiDropdownRef                   = useRef<HTMLDivElement>(null);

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
    if (payFrom)        params.set("pay_from", payFrom);
    if (payTo)          params.set("pay_to", payTo);
    if (regFrom)        params.set("reg_from", regFrom);
    if (regTo)          params.set("reg_to", regTo);
    if (sinCrucePreventiva) params.set("sin_cruce_preventiva", "1");
    if (paymentMethod === "WOMPI%" && wompiTipo) params.set("wompi_tipo", wompiTipo);
    params.set("page", String(currentPage));

    try {
      const res  = await fetch(`/api/cruce?${params}`, { signal });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudieron cargar los pagos");
      setData(json.data || []);
      setTotal(json.count || 0);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  }, [search, paymentMethod, payFrom, payTo, regFrom, regTo, sinCrucePreventiva, wompiTipo]);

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
  }, [search, paymentMethod, payFrom, payTo, regFrom, regTo, sinCrucePreventiva, wompiTipo, fetchData]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dl.abierto && dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) dl.cerrar();
      if (wompiDl.abierto && wompiDropdownRef.current && !wompiDropdownRef.current.contains(e.target as Node)) wompiDl.cerrar();
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [dl, wompiDl]);

  // Los números de la bandeja. Se piden al montar y cada vez que algo pudo moverlos
  // (una corrida, una corrección en una excepción). Si fallan, la bandeja sale sin
  // números: no es un dato que justifique un aviso.
  const fetchConteos = useCallback(async () => {
    try {
      const res = await fetch("/api/cruce/exceptions?solo_conteos=1");
      const json = await res.json();
      if (res.ok) setConteos(json.conteos ?? null);
    } catch { /* sin números */ }
  }, []);
  useEffect(() => {
    (async () => { await fetchConteos(); })();
  }, [fetchConteos]);

  const buildDownloadParams = () => {
    const params = new URLSearchParams();
    if (search)        params.set("search", search);
    if (paymentMethod) params.set("payment_method", paymentMethod);
    if (payFrom)        params.set("pay_from", payFrom);
    if (payTo)          params.set("pay_to", payTo);
    if (regFrom)        params.set("reg_from", regFrom);
    if (regTo)          params.set("reg_to", regTo);
    if (sinCrucePreventiva) params.set("sin_cruce_preventiva", "1");
    if (paymentMethod === "WOMPI%" && wompiTipo) params.set("wompi_tipo", wompiTipo);
    return params;
  };

  const downloadExcel = async () => {
    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    try {
      const res  = await fetch(`/api/cruce/download?${buildDownloadParams()}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      const allRows = conColumnasDeRenglon(json.data || []);
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros para acotar la búsqueda.");
      }
      buildXlsx(allRows, `cruce_cartera_${new Date().toISOString().slice(0, 10)}.xlsx`, "Cruce de Cartera");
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
      const res  = await fetch(`/api/cruce/download?${buildDownloadParams()}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros para acotar la búsqueda.");
      }
      const rows = conColumnasDeRenglon(json.data || []);
      buildCsv(rows, `cruce_cartera_${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (err) {
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  };

  // Reporte "WOMPI del día": TODOS los WOMPI que entraron ese día (fecha de ingreso),
  // leídos del consolidado — incluidos los apartados, que ya no están en el cruce.
  // Es un reporte de métricas link vs. manual, así que no lleva estado del cruce ni
  // marca de apartado: las columnas del consolidado + una sola que dice el método.
  // Usa el filtro reg_from/reg_to de la vista si está puesto; si no, hoy.
  const downloadWompiReport = async (format: "excel" | "csv") => {
    wompiDl.cerrar();
    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    try {
      const hoy = new Date().toISOString().slice(0, 10);
      const rf = regFrom || hoy;
      const rt = regTo   || hoy;
      const params = new URLSearchParams({ reg_from: rf, reg_to: rt });
      const res  = await fetch(`/api/cruce/wompi-report/download?${params}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros para acotar la búsqueda.");
      }
      const rows: Record<string, unknown>[] = json.data || [];
      if (rows.length === 0) {
        setFetchNota("No hay pagos WOMPI para ese día (fecha de ingreso).");
        return;
      }
      // Una sola columna legible al frente. `metodo_de_pago` la llena el pipeline en
      // cada corrida para todos los WOMPI; si viene vacía es que aún no ha corrido
      // sobre ese pago, y se deja vacía en vez de adivinar.
      const enriched = rows.map(({ incp, ci, payment_time, ...r }) => {
        const esAutomatico = r.metodo_de_pago === "WOMPI (Genera Link)";
        return {
          "Método WOMPI": esAutomatico
            ? "Automático"
            : r.metodo_de_pago === "PAGOS MANUALES"
            ? "Manual"
            : "",
          // El INCP lo pega la ruta desde cruce_cartera (cualquier estado) o, para los
          // apartados, desde pagos_apartados.incp_resuelto. Vacío cuando no hay dato.
          //
          // `incp` y `ci` se sacan del spread a propósito: NO son columnas del
          // consolidado sino añadidos de la ruta, así que dejarlos pasar sacaría la
          // misma cadena dos veces en el Excel ("INCP" e "incp", "CI" y "ci").
          // Distinto de `metodo_de_pago`, que sí es columna real y se conserva cruda
          // al lado de su versión legible.
          INCP: incp ?? "",
          // El CI sale de cruce_cartera.ci, que `cruzar.py` llena desde la columna
          // "Comprobante" del ReportePagosWompi. Por eso solo lo traen los pagos
          // automáticos: los manuales no figuran en ese reporte. Formato `CI-17632`,
          // completo tal como se guarda — si el área lo quiere solo con el número,
          // es recortar el prefijo aquí.
          CI: ci ?? "",
          ...r,
          // Pedido del área (5/8): en los automáticos el Programa sale solo con su
          // código. Se corta en el PRIMER " - " (con espacios: sin ellos, un código
          // con guion interno se partiría por la mitad), porque hay nombres de
          // catálogo que traen dos — "DPWBI47 - Dip. en Power BI - Análisis y
          // Visualización…". Va DESPUÉS del spread o `...r` lo pisa con el valor
          // original; como la clave ya existe en `r`, el orden de columnas no cambia.
          //
          // Los manuales NO se tocan: ahí el Programa sale de `ref. 2` del CSV, que
          // es texto libre de quien paga. Hoy 237 de 927 traen el formato por copiar
          // y pegar del catálogo, pero nadie lo garantiza — el día que alguien
          // escriba "Pago cuota 2 - agosto", el reporte diría que el programa es
          // "Pago cuota 2".
          program: esAutomatico ? String(r.program ?? "").split(" - ")[0].trim() : r.program,
          // Pedido del área (11/8): la celda de Fecha Pago lleva fecha y hora.
          // La hora la guarda `matching-test` en `consolidated_transactions.payment_time`
          // desde el 11 de agosto, leída del CSV de WOMPI. Los pagos anteriores a esa
          // fecha la tienen vacía y salen solo con el día — no se rellena ni se inventa.
          //
          // `payment_time` sale del spread por el mismo motivo que `incp` y `ci`: si se
          // deja pasar, el Excel saca una columna suelta de más al final además de la
          // fecha ya compuesta. Y la composición va DESPUÉS del `...r` o el valor
          // original la pisa; como la clave ya existe en `r`, el orden de columnas no
          // cambia.
          payment_date: payment_time
            ? `${r.payment_date} ${payment_time}`
            : r.payment_date,
        };
      });
      if (format === "excel") buildXlsx(enriched, `wompi_del_dia_${rt}.xlsx`, "WOMPI del día");
      else buildCsv(enriched, `wompi_del_dia_${rt}.csv`);
    } catch (err) {
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  };

  const totalPages = Math.ceil(total / PAGE_SIZE);
  const hayCompartidos = data.some((r) => r.compartido);

  const handlePage = (p: number) => {
    setPage(p);
    fetchData(p);
  };

  const handleTriggerDone = () => {
    if (tab === "todas") fetchData(page);
    else excepcionesRef.current?.refresh();
    fetchConteos();
  };

  // El pipeline corre 1 vez al día: corregir el INCP de una fila ya cruzada tiene que poder
  // reprocesarse en el momento, o la plata no se mueve hasta la corrida del día siguiente.
  // En la pestaña "Excepciones" el badge lo pone su propio componente, así que aquí solo se
  // refresca (y se muestra) cuando la pestaña activa es "Todas".
  const { fireTrigger, reprocesoBadge, isRecalculando, marcaFila } = useReproceso(() => {
    if (tab === "todas") fetchData(page);
  });

  const getEdit = (row: CruceRow): EditState =>
    edits[row.matching_key] ?? {
      incp: row.incp ?? "",
      correo_2: row.correo_2 ?? "",
      nombre: row.nombre ?? "",
      metodo_de_pago: row.metodo_de_pago ?? "",
      ci: row.ci ?? "",
    };

  const setEdit = (row: CruceRow, field: keyof EditState, value: string) => {
    setEdits((prev) => ({
      ...prev,
      [row.matching_key]: { ...getEdit(row), ...prev[row.matching_key], [field]: value },
    }));
  };

  // Solo hay algo que guardar si el usuario cambió INCP o Correo(2): los otros tres campos
  // se reenvían tal cual vinieron. Sin este chequeo, un clic de más marcaría la fila como
  // `corregido_manual` sin haber corregido nada, y el pipeline dejaría de re-evaluarla.
  const hasEdit = (row: CruceRow) => {
    const edit = getEdit(row);
    return edit.incp !== (row.incp ?? "") || edit.correo_2 !== (row.correo_2 ?? "");
  };

  const handleSaveCruce = async (row: CruceRow) => {
    const edit = getEdit(row);
    // Un guardado a la vez; el ref frena el doble clic antes de que se pinte el botón apagado.
    if (guardandoRef.current) return;
    guardandoRef.current = true;
    setSavingKey(row.matching_key);
    setRowError((prev) => ({ ...prev, [row.matching_key]: null }));
    setRowMessage((prev) => ({ ...prev, [row.matching_key]: "" }));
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
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo guardar la corrección");
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key
        ? { ...r, incp: edit.incp, correo_2: edit.correo_2 }
        : r));
      setEdits((prev) => {
        const next = { ...prev };
        delete next[row.matching_key];
        return next;
      });
      setRowMessage((prev) => ({ ...prev, [row.matching_key]: "Guardado. Se aplica al terminar el recálculo." }));
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      guardandoRef.current = false;
      setSavingKey(null);
    }
  };

  const fmt = (v: string | null) => v || "—";
  const fmtMonto = (v: number | null) =>
    v != null ? new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(v) : "—";

  // ── Rediseño (lienzo «4 · Identificación», Ident-C) ─────────────────────────
  // Las dos pestañas de antes son ahora carpetas de una bandeja: las excepciones
  // por motivo arriba, «Todas las cruzadas» abajo. Lo de adentro no cambió.
  const SVG = { fill: "none", stroke: "currentColor", strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  const EQUIS = <svg width="12" height="12" viewBox="0 0 24 24" strokeWidth={2.2} {...SVG}><path d="M6 6l12 12M18 6 6 18" /></svg>;
  const FLECHA = (gira: boolean) => <svg className={`flecha ${gira ? "gira" : ""}`} width="14" height="14" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="m6 9 6 6 6-6" /></svg>;

  const carpeta = (valor: string, nombre: string, n: number | undefined) => (
    <button key={valor} type="button" className={`carpeta ${bandeja === valor ? "on" : ""} ${n === 0 ? "cero" : ""}`} onClick={() => setBandeja(valor)} aria-current={bandeja === valor ? "true" : undefined}>
      <span>{nombre}</span>
      {n !== undefined && <span className="c">{n.toLocaleString("es-CO")}</span>}
    </button>
  );

  const nomMedio = (v: string) => methods.find((m) => m.value === v)?.label ?? v;
  const activos: { txt: string; quitar: () => void }[] = [];
  if (paymentMethod) activos.push({ txt: `Medio de pago: ${nomMedio(paymentMethod)}`, quitar: () => { setPaymentMethod(""); setWompiTipo(""); setPage(1); } });
  if (wompiTipo && paymentMethod === "WOMPI%") activos.push({ txt: `WOMPI: ${wompiTipo === "automatico" ? "automáticos" : "manuales"}`, quitar: () => { setWompiTipo(""); setPage(1); } });
  if (payFrom || payTo) activos.push({ txt: `Pago ${payFrom ? `desde ${payFrom} ` : ""}${payTo ? `hasta ${payTo}` : ""}`, quitar: () => { setPayFrom(""); setPayTo(""); setPage(1); } });
  if (regFrom || regTo) activos.push({ txt: `Ingreso ${regFrom ? `desde ${regFrom} ` : ""}${regTo ? `hasta ${regTo}` : ""}`, quitar: () => { setRegFrom(""); setRegTo(""); setPage(1); } });
  if (sinCrucePreventiva) activos.push({ txt: "Sin cruce con Cartera", quitar: () => { setSinCrucePreventiva(false); setPage(1); } });
  const limpiar = () => { setPaymentMethod(""); setPayFrom(""); setPayTo(""); setRegFrom(""); setRegTo(""); setSinCrucePreventiva(false); setWompiTipo(""); setPage(1); };

  const desde = Math.max(1, Math.min(page - 2, Math.max(1, totalPages - 4)));
  const paginas = Array.from({ length: Math.min(5, Math.max(totalPages, 1)) }, (_, i) => desde + i).filter((n) => n <= Math.max(totalPages, 1));

  const descargar = (formato: "excel" | "csv") => {
    dl.cerrar();
    if (tab === "todas") { if (formato === "excel") downloadExcel(); else downloadCSV(); }
    else excepcionesRef.current?.descargar(formato);
  };

  return (
    <div className="rd-ident">
      <div className="wrap">
        <div className="page">
          <div className="head">
            <div>
              <h1>Identificación</h1>
              <p className="lede">De quién es cada pago. Elige una bandeja a la izquierda.</p>
            </div>
            <div className="acciones">
              <TriggerCruceButton onDone={handleTriggerDone} onAviso={setAvisoCruce} />
              <div className="dlw" ref={wompiDropdownRef}>
                <button className="btn2" type="button" onClick={() => wompiDl.alternar()} aria-expanded={wompiDl.abierto} disabled={loading}>
                  <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={1.9} {...SVG}><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M9 17v-3m3 3v-5m3 5v-2" /></svg>
                  Reporte WOMPI del día
                  {FLECHA(wompiDl.abierto && !wompiDl.cierra)}
                </button>
                {wompiDl.abierto && (
                  <div className={`dlmenu ${wompiDl.cierra ? "cierra" : ""}`}>
                    <button type="button" className="dlop" onClick={() => downloadWompiReport("excel")}>Excel (.xlsx)</button>
                    <button type="button" className="dlop" onClick={() => downloadWompiReport("csv")}>CSV</button>
                  </div>
                )}
              </div>
              <div className="dlw" ref={dropdownRef}>
                <button className="btn2" type="button" onClick={() => dl.alternar()} aria-expanded={dl.abierto} disabled={tab === "todas" && (loading || total === 0)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={1.9} {...SVG}><path d="M12 4v12m0 0 4-4m-4 4-4-4" /><path d="M4 18v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" /></svg>
                  Descargar
                  {FLECHA(dl.abierto && !dl.cierra)}
                </button>
                {dl.abierto && (
                  <div className={`dlmenu ${dl.cierra ? "cierra" : ""}`}>
                    <button type="button" className="dlop" onClick={() => descargar("excel")}>Excel (.xlsx)</button>
                    <button type="button" className="dlop" onClick={() => descargar("csv")}>CSV</button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <AvisoError aviso={avisoCruce} onCerrar={() => setAvisoCruce(null)} className="" />

          <div className="zona">
            <nav className="bandeja" aria-label="Bandejas">
              <span className="bt">Por identificar</span>
              {carpeta("exc:", "Todas las excepciones", conteos?.[""])}
              {MOTIVOS_BANDEJA.map(([m, nombre]) => carpeta(`exc:${m}`, nombre, conteos?.[m]))}
              {carpeta("exc:no_identificable", "No identificado", conteos?.no_identificable)}
              <hr />
              <span className="bt">Ya identificados</span>
              {carpeta("todas", "Todas las cruzadas", tab === "todas" && !loading ? total : undefined)}
            </nav>

            <div className="derecha">
              {tab === "excepciones" ? (
                <CruceExcepcionesView ref={excepcionesRef} motivo={motivoExc} onRecargado={fetchConteos} />
              ) : (
                <>
                  <div className="sub">
                    <h2>Todas las cruzadas</h2>
                    <p>Pagos que ya tienen a quién se cruzó. Corrige el INCP o el Correo(2) si cruzó contra la inscripción equivocada.</p>
                  </div>
                  <div className="barra">
                    <label className="buscar">
                      <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                      <span className="sr">Buscar</span>
                      <input type="search" placeholder="Documento, código, correo o VAL" value={search} onChange={(e) => setSearch(e.target.value)} />
                    </label>
                    <button className={`btn2 ${activos.length || panel.abierto ? "activo" : ""}`} type="button" onClick={() => panel.alternar()} aria-expanded={panel.abierto}>
                      <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M4 6h16M7 12h10M10 18h4" /></svg>
                      Filtros
                      {activos.length > 0 && <span className="cuenta">{activos.length}</span>}
                    </button>
                  </div>

                  {panel.abierto && (
                    <div className={`fpanel ${panel.cierra ? "cierra" : ""}`}>
                      <div className="fg">
                        <span className="fl">Medio de pago</span>
                        <div className="chipsF">
                          <button type="button" className={`chip ${!paymentMethod ? "on" : ""}`} onClick={() => { setPaymentMethod(""); setWompiTipo(""); setPage(1); }}>Todos</button>
                          {methods.map((m) => (
                            <button key={m.value} type="button" className={`chip ${paymentMethod === m.value ? "on" : ""}`}
                              onClick={() => { setPaymentMethod(m.value); if (m.value !== "WOMPI%") setWompiTipo(""); setPage(1); }}>{m.label}</button>
                          ))}
                        </div>
                      </div>
                      <div className="fg">
                        <span className="fl">WOMPI</span>
                        <div className="chipsF">
                          {([["", "Todos"], ["automatico", "Automáticos"], ["manual", "Manuales"]] as [string, string][]).map(([v, n]) => (
                            <button key={n} type="button" className={`chip ${wompiTipo === v ? "on" : ""}`} disabled={paymentMethod !== "WOMPI%"}
                              title={paymentMethod !== "WOMPI%" ? "Elige WOMPI como medio de pago" : undefined}
                              onClick={() => { setWompiTipo(v); setPage(1); }}>{n}</button>
                          ))}
                        </div>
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
                        <label className="unico">
                          <input type="checkbox" checked={sinCrucePreventiva} onChange={(e) => { setSinCrucePreventiva(e.target.checked); setPage(1); }} />
                          Sin cruce con Cartera
                        </label>
                      </div>
                      <div className="fpie">
                        {activos.length > 0 && <button className="limpiar" type="button" onClick={limpiar}>Limpiar filtros</button>}
                        <button className="btnP" type="button" onClick={() => panel.alternar()}>Ver {total.toLocaleString("es-CO")} pagos</button>
                      </div>
                    </div>
                  )}
                  {!panel.abierto && activos.length > 0 && (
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
                      <span>Documento</span><span>Fecha pago</span><span>Código 1</span><span>Código 2</span><span>Correo</span><span>Medio</span><span>Programa</span><span>Teléfono</span><span>Matrícula</span><span>INCP</span><span>Correo(2)</span><span>Nombre</span><span>Método</span><span>CI</span><span>Cruce</span><span>Estado</span><span className="acc">Acciones</span>
                    </div>
                    <div className="cuerpo" key={page}>
                      {loading && data.length === 0 && Array.from({ length: 8 }).map((_, i) => (
                        <div key={i} className="tr cargando">{Array.from({ length: 16 }).map((_, j) => <span key={j} />)}<span className="acc" /></div>
                      ))}
                      {data.map((row) => {
                        const edit    = getEdit(row);
                        const saving  = savingKey === row.matching_key;
                        const changed = hasEdit(row);
                        // Solo el renglón del pagador se puede editar: es el único que
                        // corresponde a la fila de `cruce_cartera` (Invariantes 6.1).
                        const editable = !row.compartido || row.principal;
                        return (
                          <div key={row.renglon_id} className="tr fila">
                            <span className="docc">
                              <span className="mono" style={{ fontWeight: 500 }}>{fmt(row.identification)}</span>
                              {row.compartido && row.titular && <span className="titular">{row.titular}</span>}
                              {row.compartido && (
                                <span className="compartido" title="Este pago cubrió cuotas de dos personas. Se guarda una sola vez; acá se muestra repartido, y cada renglón lleva el monto que le tocó a cada una.">Pago compartido</span>
                              )}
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
                              {editable ? (
                                <input className="inp" aria-label="INCP" value={edit.incp} disabled={saving} onChange={(e) => setEdit(row, "incp", e.target.value)} title="INCP — corrígelo si el pago cruzó contra la inscripción equivocada" />
                              ) : (
                                <span className="mono" title="La inscripción que pagó esta persona. El INCP del pago se corrige en el renglón del pagador.">{fmt(row.incp)}</span>
                              )}
                            </span>
                            <span>
                              {editable ? (
                                <input className="inp" aria-label="Correo(2)" value={edit.correo_2} disabled={saving} onChange={(e) => setEdit(row, "correo_2", e.target.value)} />
                              ) : (
                                <span className="mono">{fmt(row.correo_2)}</span>
                              )}
                            </span>
                            <span><span className="trunc" title={row.nombre ?? ""}>{fmt(row.nombre)}</span></span>
                            <span>{fmt(row.metodo_de_pago)}</span>
                            <span className="mono">{fmt(row.ci)}</span>
                            <span><span className="trunc" title={row.cruce ?? ""}>{fmt(row.cruce)}</span></span>
                            <span className="excc">
                              <span className={`mot ${isRecalculando(row.matching_key) ? "rec" : "ok"}`}><i />{isRecalculando(row.matching_key) ? "Recalculando" : "Cruzado"}</span>
                              {editable && rowMessage[row.matching_key] && <span className="rowmsg">{rowMessage[row.matching_key]}</span>}
                              {editable && marcaFila(row.matching_key)}
                              {editable && (
                                <AvisoError aviso={rowError[row.matching_key]} onCerrar={() => setRowError((prev) => ({ ...prev, [row.matching_key]: null }))} compacto />
                              )}
                            </span>
                            <span className="acc">
                              {changed && editable && (
                                <button className="resolver" type="button" onClick={() => handleSaveCruce(row)}
                                  disabled={savingKey !== null || isRecalculando(row.matching_key)}
                                  title={savingKey !== null && !saving ? "Espera a que termine el otro guardado" : "Guardar la corrección de INCP / Correo(2)"}>
                                  {saving ? "Guardando…" : "Guardar"}
                                </button>
                              )}
                            </span>
                          </div>
                        );
                      })}
                      {!loading && data.length === 0 && <p className="vacio">Ningún pago coincide con lo que buscas.</p>}
                    </div>
                  </div>

                  <div className="pie2">
                    <span className="num">
                      <b>{total.toLocaleString("es-CO")}</b> pagos encontrados
                      {/* El contador cuenta PAGOS, que es lo que pagina. Con un pago
                          compartido la página trae más renglones que pagos. */}
                      {hayCompartidos && ` (${data.length.toLocaleString("es-CO")} renglones${totalPages > 1 ? " en esta página" : ""})`}
                      {" "}· página {page} de {Math.max(totalPages, 1)}
                    </span>
                    <div className="pager" role="group" aria-label="Páginas">
                      <button type="button" onClick={() => handlePage(1)} disabled={page === 1} aria-label="Primera página">«</button>
                      <button type="button" onClick={() => handlePage(page - 1)} disabled={page === 1} aria-label="Página anterior">‹</button>
                      {paginas.map((n) => <button key={n} type="button" className={n === page ? "on" : ""} onClick={() => handlePage(n)}>{n}</button>)}
                      <button type="button" onClick={() => handlePage(page + 1)} disabled={page >= totalPages} aria-label="Página siguiente">›</button>
                      <button type="button" onClick={() => handlePage(totalPages)} disabled={page >= totalPages} aria-label="Última página">»</button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
