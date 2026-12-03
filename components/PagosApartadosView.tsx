"use client";

import { Fragment, useEffect, useState, useCallback, useRef } from "react";
import * as XLSX from "xlsx";
import { useSessionState } from "@/lib/useSessionState";
import { useReproceso } from "@/lib/useReproceso";
import { etiquetaCategoria } from "@/lib/apartados";
import AvisoError from "@/components/AvisoError";
import { useAbreCierra } from "@/lib/useAbreCierra";
import "@/styles/rediseno/apartados.css";
import { avisoDe, errorDeRespuesta, type Aviso } from "@/lib/aviso";

type PagoApartadoRow = {
  matching_key: string;
  tipo: string;
  origen: string;
  es_pago_unico: boolean | null;
  incp_resuelto: string | null;
  aparicion: string | null;
  fecha_marcada: string | null;
  fecha_ingreso: string | null;
  val: string | null;
  identification: string | null;
  payment_date: string | null;
  transaction_code_1: string | null;
  transaction_code_2: string | null;
  email: string | null;
  payment_method: string | null;
  program: string | null;
  phone: string | null;
  payment_amount: number | null;
  nota: string | null;
};


export default function PagosApartadosView() {
  const [data, setData]             = useState<PagoApartadoRow[]>([]);
  const [total, setTotal]           = useState(0);
  const [page, setPage]             = useState(1);
  const [loading, setLoading]       = useState(false);
  const [search, setSearch]         = useSessionState("pagos_apartados.search", "");
  const [tipo, setTipo]             = useSessionState("pagos_apartados.tipo", "");
  const [regFrom, setRegFrom]       = useSessionState("pagos_apartados.regFrom", "");
  const [regTo, setRegTo]           = useSessionState("pagos_apartados.regTo", "");
  const [fetchError, setFetchError] = useState<Aviso | null>(null);
  const [fetchNota, setFetchNota]   = useState("");
  // Los motivos de "Otros", para ofrecerlos en el filtro igual que en el
  // Consolidado (la lista sale del catálogo + los que ya están en uso).
  const [motivos, setMotivos]       = useState<{ nombre: string; usos: number }[]>([]);
  const dl = useAbreCierra(300);
  // La casilla de INCP que se está escribiendo (una a la vez).
  const [editando, setEditando]     = useState<string | null>(null);
  // Los números de las tarjetas por tipo: el total de cada caja, sin filtros.
  const [conteos, setConteos]       = useState<Record<string, number> | null>(null);
  const [edits, setEdits]           = useState<Record<string, string>>({});
  const [rowError, setRowError]     = useState<Record<string, Aviso | null>>({});
  const [rowMessage, setRowMessage] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey]   = useState<string | null>(null);
  // Un guardado a la vez (2/12/2026); el ref frena el doble clic antes de que se pinte.
  const enCursoRef                  = useRef(false);
  const [desmarcadas, setDesmarcadas] = useState<Set<string>>(new Set());
  const searchTimeout    = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const tableContainerRef  = useRef<HTMLDivElement>(null);
  const dropdownRef        = useRef<HTMLDivElement>(null);

  const PAGE_SIZE = 100;

  const fetchData = useCallback(async (currentPage = 1) => {
    if (abortControllerRef.current) abortControllerRef.current.abort();
    abortControllerRef.current = new AbortController();
    const signal = abortControllerRef.current.signal;

    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    const params = new URLSearchParams();
    if (search)  params.set("search", search);
    if (tipo)    params.set("tipo", tipo);
    if (regFrom) params.set("reg_from", regFrom);
    if (regTo)   params.set("reg_to", regTo);
    params.set("page", String(currentPage));

    try {
      const res  = await fetch(`/api/pagos-apartados?${params}`, { signal });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudieron cargar los pagos apartados");
      setData(json.data || []);
      setTotal(json.count || 0);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  }, [search, tipo, regFrom, regTo]);

  useEffect(() => {
    (async () => {
      try {
        const res  = await fetch("/api/pagos-apartados/motivos");
        const json = await res.json();
        if (res.ok) setMotivos(json.data ?? []);
      } catch {
        // falla silenciosa: el filtro se queda con los 6 tipos de siempre
      }
    })();
  }, []);

  useEffect(() => {
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    searchTimeout.current = setTimeout(() => {
      setPage(1);
      fetchData(1);
    }, 400);
    return () => { if (searchTimeout.current) clearTimeout(searchTimeout.current); };
  }, [search, tipo, regFrom, regTo, fetchData]);


  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dl.abierto && dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) dl.cerrar();
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [dl]);

  const fetchConteos = useCallback(async () => {
    try {
      const res = await fetch("/api/pagos-apartados?solo_conteos=1");
      const json = await res.json();
      if (res.ok) setConteos(json.conteos ?? null);
    } catch { /* las tarjetas salen sin número */ }
  }, []);
  useEffect(() => {
    (async () => { await fetchConteos(); })();
  }, [fetchConteos]);

  const totalPages = Math.ceil(total / PAGE_SIZE);

  const handlePage = (p: number) => {
    setPage(p);
    fetchData(p);
  };

  // El pipeline corre 1 vez al día; una corrección manual aquí (INCP resuelto o
  // desmarcar) debe poder reprocesarse de inmediato en vez de esperar al cron (spec §6).
  // Best-effort: si el trigger falla (ej. TRIGGER_TOKEN no configurado en este entorno),
  // no bloquea ni revierte la corrección ya guardada.
  const { fireTrigger, reprocesoBadge, marcaFila } = useReproceso(() => { fetchData(page); fetchConteos(); });

  const buildDownloadParams = () => {
    const params = new URLSearchParams();
    if (search)  params.set("search", search);
    if (tipo)    params.set("tipo", tipo);
    if (regFrom) params.set("reg_from", regFrom);
    if (regTo)   params.set("reg_to", regTo);
    return params;
  };

  const downloadExcel = async () => {
    setLoading(true);
    setFetchError(null);
    setFetchNota("");
    try {
      const res  = await fetch(`/api/pagos-apartados/download?${buildDownloadParams()}`);
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo descargar el archivo");
      const allRows = json.data || [];
      if (json.truncated) {
        setFetchNota("Se descargaron las primeras 50.000 filas. Usa los filtros para acotar la búsqueda.");
      }
      const ws = XLSX.utils.json_to_sheet(allRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Pagos Apartados");
      XLSX.writeFile(wb, `pagos_apartados_${new Date().toISOString().slice(0, 10)}.xlsx`);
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
      const res  = await fetch(`/api/pagos-apartados/download?${buildDownloadParams()}`);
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
      a.download = `pagos_apartados_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setFetchError(avisoDe(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSaveIncp = async (row: PagoApartadoRow) => {
    const incpResuelto = (edits[row.matching_key] ?? row.incp_resuelto ?? "").trim();
    if (enCursoRef.current) return;
    enCursoRef.current = true;
    setSavingKey(row.matching_key);
    setRowError((prev) => ({ ...prev, [row.matching_key]: null }));
    setRowMessage((prev) => ({ ...prev, [row.matching_key]: "" }));
    try {
      const res  = await fetch("/api/pagos-apartados", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matching_key: row.matching_key, incp_resuelto: incpResuelto || null }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo guardar el INCP");
      setData((prev) => prev.map((r) => r.matching_key === row.matching_key ? { ...r, incp_resuelto: incpResuelto || null } : r));
      setRowMessage((prev) => ({ ...prev, [row.matching_key]: "INCP guardado. Vuelve al proceso en el próximo cruce." }));
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      enCursoRef.current = false;
      setSavingKey(null);
    }
  };

  const handleDesmarcar = async (row: PagoApartadoRow) => {
    if (enCursoRef.current) return;
    enCursoRef.current = true;
    setSavingKey(row.matching_key);
    setRowError((prev) => ({ ...prev, [row.matching_key]: null }));
    try {
      const res  = await fetch(`/api/pagos-apartados?matching_key=${encodeURIComponent(row.matching_key)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo desmarcar el pago");
      // §3: la fila deja de pertenecer a esta pantalla, pero NO se quita de golpe —
      // se queda marcada hasta que el recálculo termina, para que se alcance a ver
      // que quedó bien. El refetch de onDone se la lleva.
      setDesmarcadas((prev) => new Set(prev).add(row.matching_key));
      setRowMessage((prev) => ({ ...prev, [row.matching_key]: "Desmarcado. Vuelve al flujo normal al terminar el recálculo." }));
      // Acción sobre UN pago → reproceso puntual (spec "Reproceso de un solo pago").
      fireTrigger(row.matching_key, { matchingKey: row.matching_key });
    } catch (err) {
      setRowError((prev) => ({ ...prev, [row.matching_key]: avisoDe(err) }));
    } finally {
      enCursoRef.current = false;
      setSavingKey(null);
    }
  };

  const fmt = (v: string | null | undefined) => v || "—";
  const fmtMonto = (v: number | null) =>
    v != null ? new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(v) : "—";

  // ── Rediseño (lienzo «7 · Pagos Apartados») ─────────────────────────────────
  const SVG = { fill: "none", stroke: "currentColor", strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  const LAPIZ = <svg width="13" height="13" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>;
  const CHECK = <svg width="14" height="14" viewBox="0 0 24 24" strokeWidth={2.6} {...SVG}><path d="M20 6 9 17l-5-5" /></svg>;
  const WM = (d: string) => <svg className="wm" width="64" height="64" viewBox="0 0 24 24" strokeWidth={1.4} {...SVG}><path d={d} /></svg>;
  // Elegida = borde, número y texto en azul; NO relleno (Guía de Diseño).
  const TIPOS: [string, string, string][] = [
    ["", "Todos", "M4 6h16M4 12h16M4 18h10"],
    ["matricula", "Matrícula", "M22 10 12 5 2 10l10 5 10-5zM6 12v5c3 2 9 2 12 0v-5"],
    ["cesantias", "Cesantías", "M3 21h18M5 21V10l7-5 7 5v11M10 21v-6h4v6"],
    ["pago_llave", "Pago por llave", "M15 7a4 4 0 1 1-3.9 5H7v3H4v-3H2v-3h9.1A4 4 0 0 1 15 7z"],
    ["numeros_uc", "Números de UC", "M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"],
    ["cheque", "Cheque", "M3 6h18v12H3zM7 14h6M16 14h2"],
    ["otros", "Otros", "M5 12h.01M12 12h.01M19 12h.01"],
  ];
  const tipoBase = tipo.startsWith("otros") ? "otros" : tipo;
  const activos = !!(search || tipo || regFrom || regTo);
  const limpiar = () => { setSearch(""); setTipo(""); setRegFrom(""); setRegTo(""); setPage(1); };

  const desde = Math.max(1, Math.min(page - 2, Math.max(1, totalPages - 4)));
  const paginas = Array.from({ length: Math.min(5, Math.max(totalPages, 1)) }, (_, i) => desde + i).filter((n) => n <= Math.max(totalPages, 1));

  return (
    <div className="rd-apart">
      <div className="wrap">
        <div className="page">
          {reprocesoBadge}
          <div className="head">
            <div>
              <h1>Pagos Apartados</h1>
              <p className="lede">Lo que sale del proceso. Escribe el INCP cuando sepas de quién es y el pago vuelve al cruce.</p>
            </div>
            <div className="dlw" ref={dropdownRef}>
              <button className={`btn2 ${dl.abierto ? "activo" : ""}`} type="button" onClick={() => dl.alternar()} aria-expanded={dl.abierto} disabled={loading || total === 0}>
                <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 4v12m0 0 4-4m-4 4-4-4" /><path d="M4 18v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" /></svg>
                Descargar
                <svg className={`flecha ${dl.abierto && !dl.cierra ? "gira" : ""}`} width="14" height="14" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {dl.abierto && (
                <div className={`dlmenu ${dl.cierra ? "cierra" : ""}`}>
                  <button type="button" className="dlop" onClick={() => { dl.cerrar(); downloadExcel(); }}>Excel (.xlsx)</button>
                  <button type="button" className="dlop" onClick={() => { dl.cerrar(); downloadCSV(); }}>CSV</button>
                </div>
              )}
            </div>
          </div>

          <div className="tipos" role="group" aria-label="Tipo de apartado">
            {TIPOS.map(([v, nombre, d]) => (
              <button key={nombre} type="button" className={`tipo ${tipoBase === v ? "on" : ""}`} aria-pressed={tipoBase === v}
                onClick={() => { setTipo(v); setPage(1); }}>
                <span className="tn">{nombre}</span>
                <b className="num">{conteos ? (conteos[v] ?? 0).toLocaleString("es-CO") : "·"}</b>
                {WM(d)}
              </button>
            ))}
          </div>

          {tipoBase === "otros" && motivos.length > 0 && (
            <div className="motivosF">
              <span className="fl">Motivo</span>
              <button type="button" className={`chip ${tipo === "otros" ? "on" : ""}`} onClick={() => { setTipo("otros"); setPage(1); }}>Todos</button>
              {motivos.map((m) => (
                <button key={m.nombre} type="button" className={`chip ${tipo === `otros:${m.nombre}` ? "on" : ""}`} onClick={() => { setTipo(`otros:${m.nombre}`); setPage(1); }}>
                  {m.nombre} {m.usos > 0 && <span className="num">{m.usos}</span>}
                </button>
              ))}
            </div>
          )}

          <div className="barra">
            <label className="buscar">
              <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <span className="sr">Buscar</span>
              <input type="search" placeholder="Documento, código, correo, motivo o VAL" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <div className="rango">
              <span className="fl">Fecha de ingreso</span>
              <label>Desde <input type="date" value={regFrom} onChange={(e) => { setRegFrom(e.target.value); setPage(1); }} /></label>
              <label>hasta <input type="date" value={regTo} onChange={(e) => { setRegTo(e.target.value); setPage(1); }} /></label>
            </div>
            {activos && <button className="limpiar" type="button" onClick={limpiar}>Limpiar filtros</button>}
          </div>

          <AvisoError aviso={fetchError} onCerrar={() => setFetchError(null)} className="" />
          {fetchNota && <p className="aviso-n">{fetchNota}</p>}

          <div className="tabla" ref={tableContainerRef}>
            <div className="tp th">
              <span>Documento</span><span>Tipo</span><span>Origen</span><span>Pago único</span><span>Aparición</span><span>Fecha pago</span><span>Código Trans. 1</span><span>Código Trans. 2</span><span>Correo</span><span>Medio de pago</span><span>Programa</span><span>Teléfono</span><span className="r">Valor</span><span>INCP resuelto</span><span>Nota</span><span className="acc">Acciones</span>
            </div>
            <div className="cuerpo" key={page}>
              {loading && data.length === 0 && Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="tp cargando">{Array.from({ length: 15 }).map((_, j) => <span key={j} />)}<span className="acc" /></div>
              ))}
              {data.map((row, i) => {
                const mk = row.matching_key;
                const isCheque = row.tipo === "cheque";
                const saving   = savingKey === mk;
                const prevDate = i > 0 ? data[i - 1].fecha_marcada : null;
                const verDia   = row.fecha_marcada !== prevDate;
                const incpValor = edits[mk] ?? row.incp_resuelto ?? "";
                const incpCambio = incpValor.trim() !== (row.incp_resuelto ?? "").trim();
                const desmarcada = desmarcadas.has(mk);
                return (
                  <Fragment key={mk}>
                    {verDia && (
                      <div className="dia"><b>Marcado el {fmt(row.fecha_marcada)}</b></div>
                    )}
                    <div className="tp fila">
                      <span className="mono fuerte">{fmt(row.identification)}</span>
                      {/* El motivo es parte de la categoría, no solo la columna Nota. */}
                      <span><span className="cat ap" title={etiquetaCategoria(row.tipo, row.nota)}><i />{etiquetaCategoria(row.tipo, row.nota)}</span></span>
                      <span>{fmt(row.origen)}</span>
                      <span>{row.es_pago_unico ? "Sí" : "—"}</span>
                      <span className="num">{isCheque ? fmt(row.aparicion) : "—"}</span>
                      <span className="num">{fmt(row.payment_date)}</span>
                      <span className="mono trunc" title={row.transaction_code_1 ?? ""}>{fmt(row.transaction_code_1)}</span>
                      <span className="mono trunc" title={row.transaction_code_2 ?? ""}>{fmt(row.transaction_code_2)}</span>
                      <span className="trunc" title={row.email ?? ""}>{fmt(row.email)}</span>
                      <span className="trunc" title={row.payment_method ?? ""}>{fmt(row.payment_method)}</span>
                      <span className="mono trunc" title={row.program ?? ""}>{fmt(row.program)}</span>
                      <span className="num">{fmt(row.phone)}</span>
                      <span className="r num fuerte">{fmtMonto(row.payment_amount)}</span>
                      <span>
                        {isCheque || desmarcada ? (
                          <span className="mono">{isCheque ? "—" : fmt(row.incp_resuelto)}</span>
                        ) : editando === mk ? (
                          <span className="enedicion">
                            <input aria-label="INCP resuelto" placeholder="INCP" autoFocus value={incpValor} disabled={saving}
                              onChange={(e) => setEdits((prev) => ({ ...prev, [mk]: e.target.value }))}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") { setEditando(null); setEdits((prev) => { const n = { ...prev }; delete n[mk]; return n; }); }
                                if (e.key === "Enter" && incpCambio && savingKey === null) { handleSaveIncp(row); setEditando(null); }
                              }} />
                            {incpCambio && (
                              <button className="ok" type="button" aria-label="Guardar INCP" disabled={savingKey !== null}
                                title={savingKey !== null && !saving ? "Espera a que termine el otro guardado" : "Guardar INCP: el pago vuelve al cruce"}
                                onClick={() => { handleSaveIncp(row); setEditando(null); }}>{CHECK}</button>
                            )}
                          </span>
                        ) : (
                          <button className={`edit ${row.incp_resuelto ? "" : "vacio2"}`} type="button" onClick={() => setEditando(mk)} title="Escribir el INCP (vacío = sigue apartado)">
                            <span className="trunc">{saving ? "Guardando…" : incpValor || "Escribir INCP"}</span>{LAPIZ}
                          </button>
                        )}
                      </span>
                      <span className="trunc" title={row.nota ?? ""}>{fmt(row.nota)}</span>
                      <span className="acc">
                        {isCheque ? (
                          <span className="auto" title="Los cheques no vuelven al proceso">Solo descarga</span>
                        ) : desmarcada ? (
                          // Ya desmarcada: sigue visible mientras recalcula, sin botones que la vuelvan a tocar.
                          <span className="recalc" title="Sale de este panel al terminar"><i />Recalculando…</span>
                        ) : (
                          <button className="abrir" type="button" onClick={() => handleDesmarcar(row)} disabled={savingKey !== null}
                            title={savingKey !== null && !saving ? "Espera a que termine el otro guardado" : "Devolver el pago al proceso normal"}>Desmarcar</button>
                        )}
                      </span>
                    </div>
                    {(rowMessage[mk] || rowError[mk] || marcaFila(mk)) && (
                      <div className="nota" role="status">
                        {rowMessage[mk] && <>{CHECK}{rowMessage[mk]}</>}
                        {marcaFila(mk)}
                        <AvisoError aviso={rowError[mk]} onCerrar={() => setRowError((prev) => ({ ...prev, [mk]: null }))} className="w-full max-w-xl" />
                      </div>
                    )}
                  </Fragment>
                );
              })}
              {!loading && data.length === 0 && <p className="vacio">Ningún pago apartado coincide con lo que buscas.</p>}
            </div>
          </div>

          <div className="pie2">
            <span className="num"><b>{total.toLocaleString("es-CO")}</b> pagos apartados · página {page} de {Math.max(totalPages, 1)}</span>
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
  );
}
