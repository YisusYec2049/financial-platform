import { NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import type { Aviso } from "@/lib/aviso";

/**
 * Del lado del servidor: convierte un fallo en el aviso que ve la persona y lo
 * deja anotado en `audit_logs` (`action = "error"`) con su origen y su código.
 * Hasta acá solo 3 de 56 rutas anotaban sus fallos, así que de los errores no
 * quedaba rastro (revisión del 2/12/2026).
 */

const LETRA: Record<Aviso["origen"], string> = {
  usuario: "U", base: "B", servidor: "S", archivo: "A", conexion: "C", desconocido: "X",
};

function nuevoCodigo(origen: Aviso["origen"]): string {
  return `${LETRA[origen]}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

interface ErrorBase { code?: string; message?: string; details?: string | null; hint?: string | null }

/**
 * Lee un error de supabase-js y decide de quién es.
 *
 * 🔴 `P0001`/`P0002` son los `raise exception` de las funciones que mueven plata
 * (`asociar_saldo()`, `descartar_pago()`…): ahí la base NO falló, frenó a propósito
 * y su mensaje ya está escrito para la persona ("Ese saldo solo tiene $X…").
 */
export function avisoDeBase(error: ErrorBase): { aviso: Omit<Aviso, "codigo">; status: number } {
  const code = error.code ?? "";
  const msg  = error.message ?? "";

  if (code === "P0001" || code === "P0002") {
    return { status: 409, aviso: {
      origen: "usuario", titulo: msg || "La base no dejó hacer el cambio",
      que: "No se movió nada.", hacer: "Revisa los datos de la cuota y del pago.", guardado: false,
    } };
  }

  // Sin respuesta: cortes de red hacia Supabase, tiempo agotado, conexiones llenas.
  // Una escritura cortada a medias pudo haber llegado, así que no se promete nada.
  const sinRespuesta = !code && /fetch failed|ECONN|ETIMEDOUT|timeout|network|socket/i.test(msg)
    || code === "57014" || code.startsWith("08") || code.startsWith("53") || code.startsWith("57P");
  if (sinRespuesta) {
    return { status: 503, aviso: {
      origen: "base", titulo: "La base de datos no respondió",
      que: code === "57014"
        ? "Tu cambio no se guardó. No es nada que hayas hecho."
        : "No sabemos si tu cambio alcanzó a guardarse. No es nada que hayas hecho.",
      hacer: "Espera unos segundos, deja que la pantalla se actualice y revisa antes de repetirlo.",
      guardado: code === "57014" ? false : null,
    } };
  }

  if (code.startsWith("23")) {
    return { status: 409, aviso: {
      origen: "base", titulo: "La base de datos rechazó el cambio",
      que: "Choca con una regla de los datos (por ejemplo, un registro repetido). No se guardó.",
      hacer: "Avisa con el código para revisarlo.", guardado: false,
    } };
  }

  if (code.startsWith("PGRST") || code.startsWith("42")) {
    return { status: 500, aviso: {
      origen: "desconocido", titulo: "Algo falló al consultar los datos",
      que: "Es un error de la plataforma, no tuyo. No se guardó.",
      hacer: "Avisa con el código para revisarlo.", guardado: false,
    } };
  }

  return { status: 500, aviso: {
    origen: "base", titulo: "La base de datos devolvió un error",
    que: "Tu cambio no se guardó. No es nada que hayas hecho.",
    hacer: "Espera unos segundos y vuelve a intentarlo. Si sigue pasando, avisa con el código.",
    guardado: false,
  } };
}

interface Contexto {
  ruta: string;
  user?: { email?: string | null } | null;
  /** Lo que ayuda a encontrarlo después (llave, matching_key, monto…). Nunca datos sensibles. */
  datos?: Record<string, unknown>;
  /** Un GET: no hay cambio que se haya guardado o no, hay datos que no llegaron. */
  lectura?: boolean;
}

/** Arma la respuesta con el aviso y deja el fallo anotado. `error` sigue viajando para las vistas viejas. */
export async function responderAviso(
  aviso: Omit<Aviso, "codigo">,
  status: number,
  ctx: Contexto,
  detalle?: ErrorBase,
): Promise<NextResponse> {
  const codigo = nuevoCodigo(aviso.origen);
  await logAudit({
    user_email: ctx.user?.email ?? "unknown",
    action: "error",
    filters: {
      ruta: ctx.ruta, origen: aviso.origen, codigo, titulo: aviso.titulo,
      ...(detalle ? { detalle: detalle.message ?? null, pg_code: detalle.code ?? null } : {}),
      ...ctx.datos,
    },
    result_count: 0,
  });
  return NextResponse.json({ error: aviso.titulo, aviso: { ...aviso, codigo } }, { status });
}

/** Atajo para el caso de siempre: `if (error) return errorDeBase(error, { ruta, user, datos })`. */
export function errorDeBase(error: ErrorBase, ctx: Contexto): Promise<NextResponse> {
  const { aviso, status } = avisoDeBase(error);
  if (ctx.lectura && aviso.origen !== "usuario") {
    return responderAviso({
      ...aviso,
      titulo: aviso.origen === "desconocido" ? "Algo falló al traer los datos" : "La base de datos no entregó los datos",
      que: "No se cambió nada. No es nada que hayas hecho.",
      hacer: "Espera unos segundos y recarga. Si sigue pasando, avisa con el código.",
      guardado: null,
    }, status, ctx, error);
  }
  return responderAviso(aviso, status, ctx, error);
}

/** Un rechazo de validación de la ruta (falta un dato, cuota cerrada…). También se anota. */
export function rechazo(titulo: string, ctx: Contexto, opciones?: { hacer?: string; status?: number }): Promise<NextResponse> {
  return responderAviso(
    { origen: "usuario", titulo, que: "No se movió nada.", hacer: opciones?.hacer ?? "", guardado: false },
    opciones?.status ?? 409,
    ctx,
  );
}

/**
 * El depósito de archivos (Supabase Storage) no respondió o rechazó la operación.
 * Es la misma base, otro servicio: se avisa como base y se dice qué pasó con el archivo.
 */
export function errorDeDeposito(
  queSePerdio: string,
  ctx: Contexto,
  detalle?: string,
): Promise<NextResponse> {
  return responderAviso({
    origen: "base",
    titulo: "El depósito de archivos no respondió",
    que: queSePerdio,
    hacer: "Espera unos segundos y vuelve a intentarlo. Si sigue pasando, avisa con el código.",
    guardado: false,
  }, 502, ctx, detalle ? { message: detalle } : undefined);
}
