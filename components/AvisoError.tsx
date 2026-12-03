"use client";

import { useState } from "react";
import type { Aviso, Origen } from "@/lib/aviso";

/**
 * El aviso de error con su origen. Colores e íconos del lienzo (tablero 8):
 * la persona ámbar, la base rojo, el servidor del cruce morado, el archivo naranja.
 * Cierra con animación (regla del rediseño: lo que abre animado, cierra animado).
 */
const ESTILO: Record<Origen, { etiqueta: string; caja: string; texto: string; icono: string; path: string }> = {
  usuario: {
    etiqueta: "Desde la pantalla", caja: "bg-amber-50 border-amber-200", texto: "text-amber-800", icono: "bg-amber-100 text-amber-800",
    path: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  },
  base: {
    etiqueta: "Base de datos", caja: "bg-red-50 border-red-200", texto: "text-red-700", icono: "bg-red-100 text-red-700",
    path: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  },
  servidor: {
    etiqueta: "Servidor del cruce", caja: "bg-violet-50 border-violet-200", texto: "text-violet-700", icono: "bg-violet-100 text-violet-700",
    path: "M3 5h18v6H3zM3 13h18v6H3zM7 8h.01M7 16h.01",
  },
  archivo: {
    etiqueta: "Archivo", caja: "bg-orange-50 border-orange-200", texto: "text-orange-700", icono: "bg-orange-100 text-orange-700",
    path: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M10 13l4 4M14 13l-4 4",
  },
  conexion: {
    etiqueta: "Conexión", caja: "bg-slate-50 border-slate-200", texto: "text-slate-700", icono: "bg-slate-100 text-slate-700",
    path: "M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01M3 3l18 18",
  },
  desconocido: {
    etiqueta: "Sin origen claro", caja: "bg-slate-50 border-slate-200", texto: "text-slate-700", icono: "bg-slate-100 text-slate-700",
    path: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17h.01",
  },
};

export default function AvisoError({ aviso, onCerrar, compacto = false, accion, className = "mt-2" }: {
  aviso: Aviso | null | undefined;
  onCerrar?: () => void;
  /** El botón que arregla el problema, si hay uno ("Volver a intentar el recálculo"). */
  accion?: { texto: string; onClick: () => void };
  className?: string;
  /** En una celda de la tabla: una línea con el origen y el título. */
  compacto?: boolean;
}) {
  const [cerrando, setCerrando] = useState(false);
  if (!aviso) return null;
  const e = ESTILO[aviso.origen] ?? ESTILO.desconocido;

  const cerrar = () => {
    if (!onCerrar) return;
    setCerrando(true);
    setTimeout(() => { setCerrando(false); onCerrar(); }, 200);
  };

  if (compacto) {
    return (
      <span role="alert" className={`inline-flex items-center gap-1 text-[11px] ${e.texto} ${cerrando ? "animate-aviso-out" : "animate-aviso-in"}`} title={[aviso.que, aviso.hacer].filter(Boolean).join(" ")}>
        <span className="font-semibold">{e.etiqueta}:</span> {aviso.titulo}
      </span>
    );
  }

  return (
    <div role="alert" className={`flex gap-3 rounded-xl border p-3 ${className} ${e.caja} ${cerrando ? "animate-aviso-out" : "animate-aviso-in"}`}>
      <span className={`shrink-0 w-8 h-8 rounded-lg grid place-items-center ${e.icono}`}>
        <svg className="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={e.path} />
        </svg>
      </span>
      <div className="flex-1 min-w-0 space-y-0.5">
        <p className={`text-[10px] font-semibold uppercase tracking-wider ${e.texto}`}>{e.etiqueta}</p>
        <p className="text-[13px] font-semibold text-gray-900 leading-snug">{aviso.titulo}</p>
        {aviso.que && <p className="text-xs text-gray-700">{aviso.que}</p>}
        {aviso.hacer && <p className="text-xs text-gray-700">{aviso.hacer}</p>}
        {aviso.codigo && (
          <p className="text-[11px] text-gray-500 pt-0.5">Código para soporte: <span className="font-mono">{aviso.codigo}</span></p>
        )}
        {accion && (
          <button type="button" onClick={accion.onClick} className="mt-2 text-xs font-medium px-3 py-1.5 rounded-lg border border-black/10 bg-white text-gray-800 hover:bg-gray-50 active:scale-95 transition-all duration-200">
            {accion.texto}
          </button>
        )}
      </div>
      {onCerrar && (
        <button type="button" onClick={cerrar} aria-label="Cerrar el aviso" className="shrink-0 self-start w-7 h-7 rounded-lg grid place-items-center text-gray-500 hover:bg-black/5">
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      )}
    </div>
  );
}
