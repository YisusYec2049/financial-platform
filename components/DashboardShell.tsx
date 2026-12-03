"use client";

import Sidebar from "@/components/Sidebar";
import { SidebarProvider } from "@/components/SidebarContext";
import { usePathname } from "next/navigation";
import "@/styles/rediseno/shell.css";

export default function DashboardShell({ children, recogida = false }: { children: React.ReactNode; recogida?: boolean }) {
  const pathname = usePathname();

  return (
    <SidebarProvider recogida={recogida}>
      <div className="rd-shell">
        <Sidebar />
        <main key={pathname} className="cont">{children}</main>
      </div>
    </SidebarProvider>
  );
}
