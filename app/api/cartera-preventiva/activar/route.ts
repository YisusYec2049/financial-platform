import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { rechazo, responderAviso } from "@/lib/errores";
import { logAudit } from "@/lib/audit";

// Regla #6 (Spec Auto Cartera): mismo patrón que /api/cruce/trigger — proxy
// server-side al endpoint HTTP del VPS (protegido por TRIGGER_TOKEN, nunca
// expuesto al cliente) que hace el swap de versión: la staging pasa a activa,
// la anterior se archiva. Irreversible desde la UI — las verificaciones se
// hacen antes de llamar a este endpoint, no después.
const AVISO_SERVIDOR = {
  origen: "servidor" as const,
  titulo: "El servidor del cruce no recibió la orden de cargar la cartera",
  que: "La cartera nueva no se activó: sigue la anterior.",
  hacer: "Vuelve a intentarlo en un minuto. Si sigue pasando, avisa con el código.",
  guardado: false,
};

const ACTIVAR_URL = "https://srv1778161.tail6b87a9.ts.net/trigger/cartera/activar";

export async function POST(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  try {
    const res  = await fetch(ACTIVAR_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.TRIGGER_TOKEN}` },
    });
    const json = await res.json().catch(() => null);

    if (!res.ok) {
      // 409 = ya hay una activación corriendo (carril aparte, su 409 es correcto).
      if (res.status === 409) {
        return rechazo(json?.error || "Ya hay una carga de cartera en curso", { ruta: "cartera-preventiva/activar", user }, { hacer: "Espera a que termine." });
      }
      return responderAviso(AVISO_SERVIDOR, 502, { ruta: "cartera-preventiva/activar", user, datos: { status_vps: res.status } });
    }

    logAudit({
      user_email: user!.email ?? "unknown",
      action: "activar_cartera",
    });

    return NextResponse.json(json ?? { success: true });
  } catch {
    return responderAviso(AVISO_SERVIDOR, 502, { ruta: "cartera-preventiva/activar", user });
  }
}
