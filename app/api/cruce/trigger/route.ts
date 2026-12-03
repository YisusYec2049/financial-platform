import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { responderAviso } from "@/lib/errores";

const TRIGGER_URL = "https://srv1778161.tail6b87a9.ts.net/trigger/cruce";

export async function POST(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  try {
    const res  = await fetch(TRIGGER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.TRIGGER_TOKEN}` },
    });
    const json = await res.json().catch(() => null);

    if (!res.ok) {
      // 401/403: el VPS no reconoce el TRIGGER_TOKEN (el primer sospechoso, ver Overview).
      // No lo arregla la persona apretando otra vez: lo arregla soporte.
      const token = res.status === 401 || res.status === 403;
      return responderAviso({
        origen: "servidor",
        titulo: token ? "El servidor del cruce rechazó la orden" : "El servidor del cruce no pudo arrancar la actualización",
        que: "No se actualizó nada. Lo que ves sigue siendo la última corrida.",
        hacer: token
          ? "Avisa con el código: es una llave de acceso del servidor, no algo que puedas arreglar desde aquí."
          : "Espera un minuto y vuelve a apretar «Actualizar cruce». Si vuelve a pasar, avisa con el código.",
        guardado: false,
      }, 502, { ruta: "/api/cruce/trigger", user, datos: { status_vps: res.status } }, { message: json?.error ?? null });
    }

    logAudit({
      user_email: user!.email ?? "unknown",
      action: "trigger_cruce",
    });

    return NextResponse.json(json ?? { success: true });
  } catch (e) {
    // El mensaje que el área le mandó varias veces a matching-test (6/11): la orden
    // ni llegó al VPS. Hasta el 2/12 no quedaba rastro de cuándo ni a quién.
    return responderAviso({
      origen: "servidor",
      titulo: "El servidor del cruce no recibió la orden",
      que: "No se actualizó nada. Lo que ves sigue siendo la última corrida.",
      hacer: "Espera un minuto y vuelve a apretar «Actualizar cruce». Si vuelve a pasar, avisa con el código.",
      guardado: false,
    }, 502, { ruta: "/api/cruce/trigger", user }, { message: e instanceof Error ? e.message : String(e) });
  }
}
