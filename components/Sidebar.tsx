"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSidebar } from "@/components/SidebarContext";
import { createClient } from "@/lib/supabase/client";

const ICONO = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };

// ⚠️ El orden de estos grupos ES el orden del menú, y sigue el orden del trabajo:
// primero se cargan los archivos, después se mira lo que entró. Cambiar etiquetas u
// orden NO cambia ninguna ruta: el área guarda enlaces (Invariantes 2.9).
const GRUPOS = [
  {
    eti: "El trabajo del día",
    items: [
      { href: "/cargar-archivos", label: "Cargar archivos", icon: <svg {...ICONO}><path d="M12 16V4m0 0L8 8m4-4 4 4" /><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg> },
      { href: "/", label: "Consolidado", icon: <svg {...ICONO}><path d="M3 5h18M3 12h18M3 19h12" /></svg> },
      { href: "/cruce", label: "Identificación", icon: <svg {...ICONO}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg> },
      { href: "/cartera-preventiva", label: "Cartera", icon: <svg {...ICONO}><rect x="3" y="5" width="18" height="15" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg> },
    ],
  },
  {
    eti: "Consultar",
    items: [
      { href: "/pagos-apartados", label: "Pagos Apartados", icon: <svg {...ICONO}><path d="M4 7h16v13H4z" /><path d="M9 3h6l1 4H8z" /></svg> },
      { href: "/historico-carteras", label: "Histórico Carteras", icon: <svg {...ICONO}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></svg> },
    ],
  },
];

export default function Sidebar() {
  const pathname = usePathname();
  const { collapsed, setCollapsed } = useSidebar();
  const [correo, setCorreo] = useState("");

  useEffect(() => {
    (async () => {
      const { data } = await createClient().auth.getUser();
      setCorreo(data.user?.email ?? "");
    })();
  }, []);

  const salir = async () => {
    await createClient().auth.signOut();
    window.location.href = "/login";
  };

  const plegarTxt = collapsed ? "Mostrar el menú" : "Recoger el menú";

  return (
    <aside className={`lado ${collapsed ? "min" : ""}`}>
      <Link className="marca" href="/cargar-archivos" title="Cruce de Cartera">
        <i>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v3" /><path d="M3 5v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3" /><path d="M21 12h-4a2 2 0 0 0 0 4h4z" /></svg>
        </i>
        <span className="mt">Cruce de Cartera</span>
      </Link>
      <nav className="menu" aria-label="Secciones">
        {GRUPOS.map((g) => (
          <div key={g.eti}>
            <div className="eti">{g.eti}</div>
            <ul>
              {g.items.map((it) => (
                <li key={it.href}>
                  <Link className={pathname === it.href ? "on" : ""} href={it.href} title={collapsed ? it.label : undefined} aria-current={pathname === it.href ? "page" : undefined}>
                    {it.icon}
                    {it.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <button className="plegar" type="button" onClick={() => setCollapsed(!collapsed)} aria-label={plegarTxt} title={plegarTxt}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /><path d="m15.5 10-2 2 2 2" /></svg>
        {plegarTxt}
      </button>
      <div className="pie">
        <span className="av" title={correo}>{correo.charAt(0) || "·"}</span>
        <span className="quien">
          <span>{correo}</span>
          <button type="button" onClick={salir}>Salir</button>
        </span>
      </div>
    </aside>
  );
}
