import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { responderAviso } from "@/lib/errores";

/**
 * ⚠️ **La URL va escrita a mano, como las otras 8.** No está en una variable de
 * entorno: así se decidió, y por eso la migración de servidor del 24 de agosto
 * pudo reutilizar el nombre de Tailscale en vez de tocar código. Seguir la
 * convención, no "mejorarla" acá.
 */
const TRIGGER_URL = "https://srv1778161.tail6b87a9.ts.net/trigger/ingesta";

/**
 * Corre la cadena completa sobre lo que haya en el depósito:
 * `sync_cartera.py && procesar_todos.py && cruzar.py && cruzar_cartera_preventiva.py`.
 *
 * 🔴 **Este botón NO sella pagos.** El sello lo pone únicamente la corrida de
 * las 9:30; `/trigger/ingesta` ya está hecho sin `--cierre-diario`. Un botón no
 * puede cerrarle la puerta a un pago, porque el sello no se deshace desde la
 * pantalla. Está anotado acá para que nadie pida "un botón que además cierre el
 * día" (§9.4 de la spec).
 *
 * El estado se consulta con `/api/cruce/trigger/status`: es el mismo carril.
 */
export async function POST(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  try {
    const res = await fetch(TRIGGER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.TRIGGER_TOKEN}` },
    });
    const json = await res.json().catch(() => null);

    if (!res.ok) {
      const token = res.status === 401 || res.status === 403;
      return responderAviso({
        origen: "servidor",
        titulo: token ? "El servidor rechazó la orden de procesar" : "El servidor no pudo arrancar el procesamiento",
        que: "No se procesó nada. Los archivos siguen en la bandeja.",
        hacer: token
          ? "Avisa con el código: es una llave de acceso del servidor, no algo que puedas arreglar desde aquí."
          : "Espera un minuto y vuelve a apretar «Procesar archivos». Si vuelve a pasar, avisa con el código.",
        guardado: false,
      }, 502, { ruta: "/api/archivos/trigger", user, datos: { status_vps: res.status } }, { message: json?.error ?? null });
    }

    logAudit({
      user_email: user!.email ?? "unknown",
      action: "trigger_ingesta",
    });

    return NextResponse.json(json ?? { success: true });
  } catch (e) {
    return responderAviso({
      origen: "servidor",
      titulo: "El servidor no recibió la orden de procesar",
      que: "No se procesó nada. Los archivos siguen en la bandeja.",
      hacer: "Espera un minuto y vuelve a apretar «Procesar archivos». Si vuelve a pasar, avisa con el código.",
      guardado: false,
    }, 502, { ruta: "/api/archivos/trigger", user }, { message: e instanceof Error ? e.message : String(e) });
  }
}
