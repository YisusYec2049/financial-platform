"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import AvisoError from "@/components/AvisoError";
import type { Aviso } from "@/lib/aviso";

const POLL_MS  = 5000;
/** Margen antes de creerle a un status que todavía no dice "running" (el VPS tarda un instante en marcarlo). */
const GRACE_MS = 10000;
/**
 * Tope duro: si la corrida no termina, se apaga el indicador igual y se refresca.
 * Medido contra el VPS el 2026-07-22: la cadena `cruzar.py` + `cruzar_cartera_preventiva.py`
 * tardó 4m45s con una corrida encolada encima, así que el tope va bien por arriba de eso.
 */
const MAX_MS   = 15 * 60 * 1000;

/**
 * Dispara el reproceso inmediato (`/api/cruce/reproceso`) tras una acción manual y hace polling
 * de `/api/cruce/reproceso/status` hasta que la corrida termina, momento en el que llama a
 * `onDone` para que la vista vuelva a traer sus datos.
 *
 * El POST sigue siendo best-effort (`.catch`) — si el VPS no responde, la acción del usuario no se
 * rompe, solo no hay reproceso. Ver §3 y §4 del "Spec — Reproceso inmediato".
 *
 * Marcado POR FILA (spec 23/07 §3): `fireTrigger(clave)` deja esa fila marcada "recalculando…"
 * mientras la corrida está en curso, y el conjunto se limpia solo al terminar. Sirve para que el
 * cambio se vea al instante sin esperar los 2-5 minutos del recálculo, y para que una fila que
 * por el cambio deja de pertenecer a la pantalla no se esfume de golpe: se queda marcada hasta
 * que el recálculo termina y ahí sí desaparece con el refetch.
 */
export function useReproceso(onDone?: () => void) {
  const [reprocesando, setReprocesando] = useState(false);
  const [recalculando, setRecalculando] = useState<Set<string>>(new Set());
  // Cuando la orden no llega al VPS. Hasta el 2/12 el `.catch` se la tragaba y la
  // pantalla se veía igual que si hubiera funcionado (Overview: TRIGGER_TOKEN, y el
  // "No se pudo contactar el servicio" del 6/11). El cambio SÍ quedó guardado: lo
  // que falta es el recálculo, y eso es lo que el aviso tiene que decir.
  const [avisoReproceso, setAvisoReproceso] = useState<Aviso | null>(null);
  const ultimaOrdenRef = useRef<{ matchingKey?: string } | undefined>(undefined);

  const pollRef      = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef(0);
  const seenRunRef   = useRef(false);
  const onDoneRef    = useRef(onDone);

  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const finish = useCallback(() => {
    stopPolling();
    setReprocesando(false);
    setRecalculando(new Set());
    onDoneRef.current?.();
  }, [stopPolling]);

  const startPolling = useCallback(() => {
    stopPolling();
    startedAtRef.current = Date.now();
    seenRunRef.current   = false;

    pollRef.current = setInterval(async () => {
      const elapsed = Date.now() - startedAtRef.current;
      if (elapsed > MAX_MS) { finish(); return; }

      try {
        const res  = await fetch("/api/cruce/reproceso/status");
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Error al consultar el estado");

        if (json.status === "running") {
          seenRunRef.current = true;
        } else if (seenRunRef.current || elapsed > GRACE_MS) {
          finish();
        }
      } catch {
        // Sin estado no se puede saber cuándo terminó: se apaga el indicador y se refresca igual.
        finish();
      }
    }, POLL_MS);
  }, [stopPolling, finish]);

  /**
   * Re-enganche al montar: si YA hay un reproceso en curso (se disparó, el usuario navegó a otra
   * vista y volvió), esta vista retoma el seguimiento aunque no haya sido ella la que lo disparó.
   * El estado vive en el servidor (un solo carril), así que basta con preguntar el status.
   *
   * Sin esto, el `useEffect(() => stopPolling)` de arriba corta el polling al desmontar: la corrida
   * sigue en el servidor pero la UI deja de seguirla, y al volver solo se hace el `fetchData` de
   * montaje — si el pipeline todavía no terminó se ve el dato viejo y nada lo actualiza después,
   * así que el cambio "parece" no aplicado.
   *
   * Si al montar ya terminó, no se engancha y no hace falta: el `fetchData` inicial ya trae el dato
   * nuevo. Las píldoras "Recalculando…" por fila NO se restauran (esa info era local y se perdió al
   * desmontar) — vuelve solo el badge global y el auto-refresco.
   */
  useEffect(() => {
    let cancelled = false;
    fetch("/api/cruce/reproceso/status")
      .then((res) => res.json())
      .then((json) => {
        if (cancelled || json?.status !== "running") return;
        setReprocesando(true);
        startPolling();
        // `startPolling` resetea `seenRunRef`, pero acabamos de ver la corrida en vivo: marcarla
        // evita que el primer poll caiga en la ventana de gracia y dé la corrida por terminada.
        seenRunRef.current = true;
      })
      .catch(() => { /* sin status no hay nada que retomar */ });
    return () => { cancelled = true; };
  }, [startPolling]);

  /**
   * `clave` identifica la fila tocada (llave, matching_key, documento…) SOLO para marcarla en
   * pantalla. `opciones.matchingKey` es otra cosa: le dice al pipeline que reprocese ese único
   * pago (~10-12 s en vez de ~29 s).
   *
   * Son parámetros distintos a propósito, no se puede reusar `clave`: mandar la llave de una
   * cuota (`3339PN46237`) como si fuera un pago haría que el pipeline no encuentre nada, aborte,
   * y el cambio del usuario se quede sin recalcular.
   *
   * `matchingKey` va solo en acciones sobre UN pago de `cruce_cartera` (corregir documento,
   * descartar número, marcar/desmarcar un apartado). NUNCA en acciones sobre una cuota (cerrar
   * cuota o cartera, valor de cuota, agregar cuota, asociar saldo, descartar pago): el modo
   * puntual de `cruzar.py` no toca la cartera preventiva de nadie más, así que acotarlo dejaría
   * el resto del efecto sin aplicar. Ante la duda, no mandarlo — omitirlo es el comportamiento
   * de siempre, correcto aunque lento.
   */
  const fireTrigger = useCallback((clave?: string, opciones?: { matchingKey?: string }) => {
    setReprocesando(true);
    setAvisoReproceso(null);
    ultimaOrdenRef.current = opciones;
    if (clave) setRecalculando((prev) => new Set(prev).add(clave));
    fetch("/api/cruce/reproceso", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opciones?.matchingKey ? { matching_key: opciones.matchingKey } : {}),
    })
      .then((res) => {
        if (!res.ok) throw new Error();
        startPolling();
      })
      .catch(() => {
        // Sin reproceso no hay nada que esperar: se quita la marca y se deja el cambio
        // ya guardado tal como está en pantalla (no se refresca, para no pisar la
        // actualización optimista con datos que el pipeline todavía no tocó).
        stopPolling();
        setReprocesando(false);
        setRecalculando(new Set());
        setAvisoReproceso({
          origen: "servidor",
          titulo: "El servidor del cruce no recibió la orden",
          que: "Tu cambio sí se guardó. Lo que no arrancó es el recálculo, así que los números todavía no cambian.",
          hacer: "Vuelve a intentarlo en un minuto. No hace falta repetir el cambio.",
          guardado: true,
        });
      });
  }, [startPolling, stopPolling]);

  const isRecalculando = useCallback((clave: string) => recalculando.has(clave), [recalculando]);

  /** Píldora por fila — se pone junto al cambio que el usuario acaba de hacer. */
  const marcaFila = (clave: string) =>
    recalculando.has(clave) ? (
      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200/80 rounded-full px-1.5 py-0.5 whitespace-nowrap">
        <svg className="w-2.5 h-2.5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
        Recalculando…
      </span>
    ) : null;

  const reintentar = () => fireTrigger(undefined, ultimaOrdenRef.current);

  // Por portal: el shell le pone un transform a la página y un `fixed` de adentro
  // dejaría de anclarse a la ventana (Invariantes 6.10).
  const tarjetaAviso = avisoReproceso && typeof document !== "undefined" ? createPortal(
    <div className="fixed bottom-5 right-5 z-50 w-[22rem] max-w-[calc(100vw-2.5rem)]">
      <AvisoError
        className="shadow-xl"
        aviso={avisoReproceso}
        onCerrar={() => setAvisoReproceso(null)}
        accion={{ texto: "Volver a intentar el recálculo", onClick: reintentar }}
      />
    </div>,
    document.body,
  ) : null;

  const reprocesoBadge = tarjetaAviso ?? (reprocesando ? (
    <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 bg-white/95 backdrop-blur border border-gray-200 shadow-lg rounded-full pl-3 pr-4 py-2 animate-fade-in">
      <svg className="w-3.5 h-3.5 animate-spin text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
      </svg>
      <span className="text-xs font-medium text-gray-700">Reprocesando…</span>
    </div>
  ) : null);

  return { fireTrigger, reprocesando, reprocesoBadge, isRecalculando, marcaFila, avisoReproceso };
}
