"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import * as XLSX from "xlsx";
import { useSessionState } from "@/lib/useSessionState";
import { useAbreCierra } from "@/lib/useAbreCierra";
import { avisoUsuario } from "@/lib/aviso";
import AvisoError from "@/components/AvisoError";
import Desplegable from "@/components/Desplegable";
import "@/styles/rediseno/historico.css";

// Las mismas columnas de Cartera Preventiva; la vista unida agrega carga_id,
// fecha_archivo, fecha_referencia y cruce_externo.
type HistoricoRow = {
  id: number;
  carga_id: string;
  cruce_externo: boolean;
  llave: string;
  inscrip: string;
  cliente: string;
  correo_elec: string | null;
  codigo_transaccion_1: string | null;
  codigo_transaccion_2: string | null;
  fecha_vencimiento: string;
  valor_cuota: number;
  valor_a_cobrar: number;
  programa: string;
  cruce_access: string;
  sistema_financiero: string | null;
  moneda: string | null;
  pago: string | null;
  fecha_pago: string | null;
  medio_pago: string | null;
  valor_pago: number | null;
  pago_confirmado: number | null;
  diferencia: number | null;
  fecha_cruce: string | null;
  notificacion: string | null;
};

type CarteraOpcion = {
  id: string;
  tipo: "viva" | "archivo";
  desde: string | null;
  hasta: string | null;
  cuotas: number;
  cuotas_con_cruce: number | null;
  cruce_desde: string | null;
  cruce_hasta: string | null;
};

const CARTERA_VIVA = "viva";
const COLUMNAS = 22;

// Las fechas de la base son instantes con zona (`…-0500` en carga_id, `…+00:00` en
// fecha_archivo), así que se formatean en hora de Colombia: dejarlo al navegador haría
// que una carga de las 8 p.m. se viera un día corrida.
const fmtDia = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("es-CO", {
    timeZone: "America/Bogota", day: "2-digit", month: "2-digit", year: "numeric",
  }).format(d);
};

// La etiqueta con la que cada fila dice de qué carga viene. Va en una celda de la tabla,
// así que no lleva el conteo de cuotas: ese número describe la cartera entera y repetido
// en cada renglón es ruido.
const etiquetaCartera = (c: CarteraOpcion) => {
  if (c.tipo === "viva") return "Cartera actual";
  // "Cartera del 24/08 al 26/08/2026": del día de carga al día en que se archivó.
  return `Cartera del ${fmtDia(c.desde).slice(0, 5)} al ${fmtDia(c.hasta)}`;
};

export default function HistoricoCarterasView() {
  const [carteras, setCarteras]     = useState<CarteraOpcion[]>([]);
  const [data, setData]             = useState<HistoricoRow[]>([]);
  const [total, setTotal]           = useState(0);
  const [page, setPage]             = useState(1);
  const [loading, setLoading]       = useState(false);
  const [fetchError, setFetchError] = useState("");
  const dl = useAbreCierra(300);
  const [search, setSearch]         = useSessionState("historico_carteras.search", "");
  const [estado, setEstado]         = useSessionState("historico_carteras.estado", "todas");
  const [cruceFrom, setCruceFrom]   = useSessionState("historico_carteras.cruceFrom", "");
  const [cruceTo, setCruceTo]       = useSessionState("historico_carteras.cruceTo", "");
  const [incluirExterno, setIncluirExterno] = useSessionState("historico_carteras.externo", false);
  const searchTimeout      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const dropdownRef        = useRef<HTMLDivElement>(null);

  const PAGE_SIZE = 100;

  useEffect(() => {
    (async () => {
      try {
        const res  = await fetch("/api/historico-carteras/carteras");
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Error al cargar las carteras");
        setCarteras(json.data || []);
      } catch (err) {
        setFetchError(err instanceof Error ? err.message : "Error inesperado");
      }
    })();
  }, []);

  const buildParams = useCallback(() => {
    const params = new URLSearchParams();
    if (search)    params.set("search", search);
    if (estado !== "todas") params.set("estado", estado);
    if (cruceFrom) params.set("cruce_from", cruceFrom);
    if (cruceTo)   params.set("cruce_to", cruceTo);
    if (incluirExterno) params.set("externo", "1");
    return params;
  }, [search, estado, cruceFrom, cruceTo, incluirExterno]);

  const fetchData = useCallback(async (currentPage = 1) => {
    if (abortControllerRef.current) abortControllerRef.current.abort();
    abortControllerRef.current = new AbortController();
    const signal = abortControllerRef.current.signal;

    setLoading(true);
    setFetchError("");
    const params = buildParams();
    params.set("page", String(currentPage));

    try {
      const res  = await fetch(`/api/historico-carteras?${params}`, { signal });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Error al cargar datos");
      setData(json.data || []);
      setTotal(json.count || 0);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setFetchError(err instanceof Error ? err.message : "Error inesperado");
    } finally {
      setLoading(false);
    }
  }, [buildParams]);

  useEffect(() => {
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    searchTimeout.current = setTimeout(() => {
      setPage(1);
      fetchData(1);
    }, 400);
    return () => { if (searchTimeout.current) clearTimeout(searchTimeout.current); };
  }, [fetchData]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dl.abierto && dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) dl.cerrar();
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [dl]);

  const totalPages = Math.ceil(total / PAGE_SIZE);
  const handlePage = (p: number) => { setPage(p); fetchData(p); };

  // ⚠️ Una cartera archivada DESPUÉS de que cargara la pantalla no está en el mapa. En ese
  // caso se muestra la fecha cruda del carga_id, nunca vacío: la columna existe para
  // explicar por qué la misma cuota sale dos veces, y en blanco no explicaría nada.
  const nombreDeCartera = (cargaId: string) => {
    const c = carteras.find((x) => x.id === cargaId);
    if (c) return etiquetaCartera(c);
    return cargaId === CARTERA_VIVA ? "Cartera actual" : cargaId.slice(0, 10);
  };

  // El archivo ya no lleva el nombre de una cartera (no hay selector); lleva el rango de
  // fechas si el filtro está puesto, que es con lo que el área identifica su descarga.
  const nombreArchivo = cruceFrom || cruceTo
    ? `${cruceFrom || "inicio"}_a_${cruceTo || "hoy"}`
    : "todas";

  const descargar = async (formato: "xlsx" | "csv") => {
    dl.cerrar();
    setLoading(true);
    setFetchError("");
    try {
      const res  = await fetch(`/api/historico-carteras/download?${buildParams()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Error al descargar");
      if (json.truncated) {
        setFetchError("Se descargaron las primeras 50,000 filas. Usa los filtros para acotar la búsqueda.");
      }
      // El orden del Excel lo dicta ESTA lista, no la base. Son las 28 columnas de la cartera
      // en el orden físico de la tabla, que es el que el área tiene en sus plantillas desde que
      // existe la sección (hay fórmulas que apuntan a la letra de la columna, no al título).
      //
      // 🔴 No se hereda el orden de la vista: `cartera_historico_todo_v` las lista agrupadas
      // por tema (quién es / la cuota / el pago), así que volcarla tal cual mueve 23 de las 28
      // letras. Y las 4 columnas de apoyo (carga_id, fecha_archivo, fecha_referencia,
      // cruce_externo) no están acá a propósito: la ruta las necesita para filtrar y ordenar,
      // el entregable no.
      //
      // ⚠️ Va una sola vez, antes de bifurcar por formato: el CSV arma sus encabezados con
      // `Object.keys(rows[0])`, así que fijar el orden solo en la rama del xlsx lo dejaría
      // saliendo con el de la vista.
      const ORDEN_ENTREGABLE = [
        "id", "llave", "inscrip", "cliente", "correo", "fecha_vencimiento", "dias_en_cartera",
        "valor_cuota", "valor_a_cobrar", "programa", "cruce_access", "fecha_pago", "medio_pago",
        "valor_pago", "codigo_transaccion_1", "codigo_transaccion_2", "correo_elec", "diferencia",
        "updated_at", "sistema_financiero", "moneda", "telefono_1", "telefono_2", "pago",
        "fecha_cruce", "notificacion", "es_wompi_automatico", "pago_confirmado",
      ];
      const COLUMNAS_INTERNAS = ["carga_id", "fecha_archivo", "fecha_referencia", "cruce_externo"];

      const rows: Record<string, unknown>[] = (json.data || []).map((row: Record<string, unknown>) => {
        const salida: Record<string, unknown> = {};
        // Primero las 28 conocidas, en su orden de siempre. El `?? ""` no es cosmético: una
        // columna vacía en TODAS las filas tiene que seguir apareciendo como encabezado, o el
        // archivo tendría 27 columnas ese día y todo lo de la derecha correría una letra.
        for (const c of ORDEN_ENTREGABLE) salida[c] = row[c] ?? "";
        // Y detrás, cualquier columna que la cartera gane mañana y esta lista no conozca: va al
        // final, así aparece en el archivo sin correrle la letra a ninguna de las 28.
        for (const c of Object.keys(row)) {
          if (!(c in salida) && !COLUMNAS_INTERNAS.includes(c)) salida[c] = row[c] ?? "";
        }
        return salida;
      });
      if (rows.length === 0) return;
      const fecha = new Date().toISOString().slice(0, 10);

      if (formato === "xlsx") {
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Histórico Cartera");
        XLSX.writeFile(wb, `historico_${nombreArchivo}_${fecha}.xlsx`);
        return;
      }

      const headers  = Object.keys(rows[0]);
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
      a.download = `historico_${nombreArchivo}_${fecha}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : "Error al descargar el archivo");
    } finally {
      setLoading(false);
    }
  };

  const fmt = (v: string | null) => v || "—";
  const fmtMonto = (v: number | null) =>
    v != null ? new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(v) : "—";

  // El mismo criterio que el filtro y que Cartera Preventiva, en texto plano: acá no van
  // badges. Un badge de la pantalla viva invita a una acción que en el histórico no
  // existe, y `notificacion`/`diferencia` describen cómo se veía la cuota el día que se
  // archivó, no cómo está hoy.
  const estadoTexto = (row: HistoricoRow) => {
    if (row.pago_confirmado != null) return "Cerrada";
    if (row.fecha_pago) return "Resuelta";
    return "Pendiente";
  };

  const hayFiltros = search || estado !== "todas" || cruceFrom || cruceTo || incluirExterno;

  // ── Rediseño (lienzo «8 · Histórico Carteras»): el mismo orden de producción, con
  // los colores nuevos, el desplegable propio y la Fecha Cruce resaltada.
  const SVG = { fill: "none", stroke: "currentColor", strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  const desde = Math.max(1, Math.min(page - 2, Math.max(1, totalPages - 4)));
  const paginas = Array.from({ length: Math.min(5, Math.max(totalPages, 1)) }, (_, i) => desde + i).filter((n) => n <= Math.max(totalPages, 1));

  return (
    <div className="rd-hist">
      <div className="wrap">
        <div className="page">
          <div className="head">
            <div className="htit">
              <h1>Histórico Carteras</h1>
              <span className="lectura">Solo lectura — todas las carteras, solo las cuotas ya cruzadas</span>
            </div>
          </div>

          <div className="panelF">
            <div className="pfila">
              <label className="buscar">
                <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                <span className="sr">Buscar</span>
                <input type="search" placeholder="Buscar por cliente, documento, inscripción, código o llave…" value={search} onChange={(e) => setSearch(e.target.value)} />
              </label>
              <div className="sel">
                {/* Sin "Pendiente": ninguna fila sin pago entra a esta sección, así que
                    elegirlo daría siempre cero y se leería como que la pantalla está rota. */}
                <Desplegable etiqueta="Estado" valor={estado} onCambio={(v) => { setEstado(v); setPage(1); }}
                  opciones={[{ valor: "todas", nombre: "Todos los estados" }, { valor: "resuelta", nombre: "Resuelta" }, { valor: "cerrada", nombre: "Cerrada" }]} />
              </div>
              <div className="rango">
                <span className="fl">Día del Cruce</span>
                <input type="date" aria-label="Día del cruce desde" value={cruceFrom} onChange={(e) => { setCruceFrom(e.target.value); setPage(1); }} />
                <span>a</span>
                <input type="date" aria-label="Día del cruce hasta" value={cruceTo} onChange={(e) => { setCruceTo(e.target.value); setPage(1); }} />
              </div>
              <button type="button" className={`caja ${incluirExterno ? "on" : ""}`} role="checkbox" aria-checked={incluirExterno}
                onClick={() => { setIncluirExterno(!incluirExterno); setPage(1); }}>
                <span className="box"><svg width="12" height="12" viewBox="0 0 24 24" strokeWidth={3} {...SVG}><path d="M20 6 9 17l-5-5" /></svg></span>
                <span><b>Cruce por fuera del sistema</b><small>cuotas cuyo pago registró el proceso manual, sin día de cruce</small></span>
              </button>
              {hayFiltros && (
                <button className="limpiar" type="button" onClick={() => { setSearch(""); setEstado("todas"); setCruceFrom(""); setCruceTo(""); setIncluirExterno(false); setPage(1); }}>
                  Limpiar filtros
                </button>
              )}
            </div>
            <div className="pfila pie3">
              <span className="num">{loading ? "Cargando…" : `${total.toLocaleString("es-CO")} registros encontrados`}</span>
              <div className="dlw" ref={dropdownRef}>
                <button className={`btn2 ${dl.abierto ? "activo" : ""}`} type="button" onClick={() => dl.alternar()} aria-expanded={dl.abierto} disabled={loading || total === 0}>
                  <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 4v12m0 0 4-4m-4 4-4-4" /><path d="M4 18v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" /></svg>
                  Descargar
                  <svg className={`flecha ${dl.abierto && !dl.cierra ? "gira" : ""}`} width="14" height="14" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="m6 9 6 6 6-6" /></svg>
                </button>
                {dl.abierto && (
                  <div className={`dlmenu ${dl.cierra ? "cierra" : ""}`}>
                    <button type="button" className="dlop" onClick={() => descargar("xlsx")}>Descargar Excel</button>
                    <button type="button" className="dlop" onClick={() => descargar("csv")}>Descargar CSV</button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {fetchError && <AvisoError aviso={avisoUsuario(fetchError)} onCerrar={() => setFetchError("")} className="" />}

          <div className="tcard">
            <div className="tabla">
              <div className="th2 th">
                <span>Llave</span><span>Cartera</span><span>Sistema Financiero</span><span>Inscrip.</span><span>Cliente</span><span>Moneda</span><span>Fecha Vencimiento</span><span className="r">Valor Cuota</span><span className="r">Pago</span><span className="r">Valor a Cobrar</span><span>Programa</span><span>Fecha Pago</span><span className="fc">Fecha Cruce</span><span>Medio de Pago</span><span className="r">Valor Pago</span><span>Código Trans. 1</span><span>Código Trans. 2</span><span>Correo Electrónico</span><span>Notificación</span><span className="r">Diferencia</span><span>Documento</span><span>Estado</span>
              </div>
              <div className="cuerpo" key={`${page}-${incluirExterno}-${estado}-${cruceFrom}-${cruceTo}`}>
                {loading && data.length === 0 && Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="th2 cargando">{Array.from({ length: COLUMNAS }).map((_, j) => <span key={j} />)}</div>
                ))}
                {data.map((row) => {
                  const viva = row.carga_id === CARTERA_VIVA;
                  return (
                    <div key={row.id} className="th2 fila">
                      <span className="mono fuerte">{fmt(row.llave)}</span>
                      <span><span className={`cart ${viva ? "viva" : ""}`}>{nombreDeCartera(row.carga_id)}</span></span>
                      <span className="mono">{fmt(row.sistema_financiero)}</span>
                      <span className="num">{fmt(row.inscrip)}</span>
                      <span className="fuerte trunc" title={row.cliente ?? ""}>{fmt(row.cliente)}</span>
                      <span>{fmt(row.moneda)}</span>
                      <span className="num">{fmt(row.fecha_vencimiento)}</span>
                      <span className="r num">{fmtMonto(row.valor_cuota)}</span>
                      <span className="r num">{fmt(row.pago)}</span>
                      <span className="r num fuerte">{fmtMonto(row.valor_a_cobrar)}</span>
                      <span className="mono trunc" title={row.programa ?? ""}>{fmt(row.programa)}</span>
                      <span className="num">{fmt(row.fecha_pago)}</span>
                      <span className="fc num">{row.cruce_externo ? <span className="bdg">Por fuera del sistema</span> : <b>{fmt(row.fecha_cruce)}</b>}</span>
                      <span className="trunc" title={row.medio_pago ?? ""}>{fmt(row.medio_pago)}</span>
                      <span className="r num">{fmtMonto(row.valor_pago)}</span>
                      <span className="mono trunc" title={row.codigo_transaccion_1 ?? ""}>{fmt(row.codigo_transaccion_1)}</span>
                      <span className="mono trunc" title={row.codigo_transaccion_2 ?? ""}>{fmt(row.codigo_transaccion_2)}</span>
                      <span className="trunc" title={row.correo_elec ?? ""}>{fmt(row.correo_elec)}</span>
                      {/* Texto plano, sin colores: el histórico describe cómo se veía la
                          cuota el día que se archivó, no invita a ninguna acción. */}
                      <span className="trunc" title={row.notificacion ?? ""}>{fmt(row.notificacion)}</span>
                      <span className="r num">{fmtMonto(row.diferencia)}</span>
                      <span className="mono fuerte">{fmt(row.cruce_access)}</span>
                      <span><span className="bdg">{estadoTexto(row)}</span></span>
                    </div>
                  );
                })}
                {!loading && data.length === 0 && <p className="vacio">No hay cuotas con los filtros aplicados.</p>}
              </div>
            </div>
            <div className="tpie">
              <span className="num">Página {page} de {Math.max(totalPages, 1)}</span>
              <div className="pager" role="group" aria-label="Páginas">
                <button type="button" onClick={() => handlePage(1)} disabled={page === 1} aria-label="Primera página">«</button>
                <button type="button" onClick={() => handlePage(page - 1)} disabled={page === 1} aria-label="Página anterior">‹</button>
                {paginas.map((n) => <button key={n} type="button" className={n === page ? "on" : ""} onClick={() => handlePage(n)}>{n}</button>)}
                <button type="button" onClick={() => handlePage(page + 1)} disabled={page >= totalPages} aria-label="Página siguiente">›</button>
                <button type="button" onClick={() => handlePage(totalPages)} disabled={page >= totalPages} aria-label="Última página">»</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
