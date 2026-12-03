"use client";

import { useCallback, useRef, useState } from "react";

/**
 * Lo que abre animado, cierra animado (regla del rediseño). `cierra` deja el
 * elemento montado los `ms` de su animación de salida; la hoja de la pantalla le
 * pone `.cierra` y anima la salida.
 */
export function useAbreCierra(ms = 300) {
  const [abierto, setAbierto] = useState(false);
  const [cierra, setCierra]   = useState(false);
  const t = useRef<ReturnType<typeof setTimeout> | null>(null);

  const abrir = useCallback(() => {
    if (t.current) clearTimeout(t.current);
    setAbierto(true);
    setCierra(false);
  }, []);

  const cerrar = useCallback(() => {
    setCierra(true);
    if (t.current) clearTimeout(t.current);
    t.current = setTimeout(() => { setAbierto(false); setCierra(false); }, ms);
  }, [ms]);

  const alternar = useCallback(() => {
    if (abierto && !cierra) cerrar();
    else abrir();
  }, [abierto, cierra, abrir, cerrar]);

  return { abierto, cierra, abrir, cerrar, alternar };
}
