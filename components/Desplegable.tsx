"use client";

import { useEffect, useRef } from "react";
import { useAbreCierra } from "@/lib/useAbreCierra";

/**
 * El desplegable del rediseño: reemplaza a los `<select>` nativos (regla del lienzo).
 * Abre y cierra animado; se cierra con Escape o con un clic afuera. Las clases
 * (`selw`, `selb`, `selm`, `selop`) las pone la hoja de la pantalla que lo usa.
 */
export default function Desplegable({ valor, opciones, onCambio, cuadrado = false, etiqueta, deshabilitado = false }: {
  valor: string;
  opciones: { valor: string; nombre: string; deshabilitada?: boolean }[];
  onCambio: (v: string) => void;
  /** `cuad`: la forma de campo de formulario (dentro de un diálogo). */
  cuadrado?: boolean;
  etiqueta: string;
  deshabilitado?: boolean;
}) {
  const m = useAbreCierra(200);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!m.abierto) return;
    const afuera = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) m.cerrar(); };
    const tecla = (e: KeyboardEvent) => { if (e.key === "Escape") m.cerrar(); };
    document.addEventListener("mousedown", afuera);
    document.addEventListener("keydown", tecla);
    return () => { document.removeEventListener("mousedown", afuera); document.removeEventListener("keydown", tecla); };
  }, [m]);

  const actual = opciones.find((o) => o.valor === valor);
  return (
    <div className="selw" ref={ref}>
      <button type="button" className={`selb ${cuadrado ? "cuad" : ""} ${m.abierto && !m.cierra ? "activo" : ""}`}
        onClick={() => m.alternar()} aria-haspopup="listbox" aria-expanded={m.abierto} aria-label={etiqueta} disabled={deshabilitado}>
        <span>{actual?.nombre ?? etiqueta}</span>
        <svg className="chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {m.abierto && (
        <div className={`selm ${m.cierra ? "cierra" : ""}`} role="listbox" aria-label={etiqueta}>
          {opciones.map((o) => (
            <button key={o.valor} type="button" role="option" aria-selected={o.valor === valor} disabled={o.deshabilitada}
              className={`selop ${o.valor === valor ? "on" : ""}`} onClick={() => { onCambio(o.valor); m.cerrar(); }}>
              <span>{o.nombre}</span>
              {o.valor === valor && (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
