"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

/**
 * La barra lateral del rediseño (marco C): fija, y se recoge con su botón —no al
 * pasar el mouse—. Las pantallas con su propia bandeja de navegación (Identificación,
 * Cartera) arrancan con ella recogida, para no tener dos menús de texto seguidos
 * (Guía de Diseño, ronda 3).
 */
type SidebarContextValue = {
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
};

const SidebarContext = createContext<SidebarContextValue | null>(null);

export function SidebarProvider({ children, recogida = false }: { children: ReactNode; recogida?: boolean }) {
  const [collapsed, setCollapsed] = useState(recogida);
  return (
    <SidebarContext.Provider value={{ collapsed, setCollapsed }}>
      {children}
    </SidebarContext.Provider>
  );
}

export function useSidebar() {
  const ctx = useContext(SidebarContext);
  if (!ctx) throw new Error("useSidebar must be used within SidebarProvider");
  return ctx;
}
