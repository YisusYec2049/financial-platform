import type { createAdminClient } from "@/lib/supabase/server";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * La plata archivada cuenta como GASTADA (invariante 1.1), salvo la que el pipeline
 * repartió el MISMO DÍA en que se archivó la cartera.
 *
 * Cuando el área aprieta "Cargar Cartera" después de la corrida de las 9:30, lo que
 * el pipeline repartió esa mañana sobre la cartera vieja se archiva con ella. No
 * pertenece a una cartera anterior en ningún sentido de negocio: es el pago de hoy,
 * atrapado por la hora de la carga. El pipeline ya lo sabe (`_reaplicable` en
 * `cruzar_cartera_preventiva.py`) y lo vuelve a aplicar sobre la cartera nueva —
 * casi siempre. Cuando no puede (2+ inscripciones, o el Excel nuevo no trae la
 * cuota), hay que asociarlo a mano, y contándolo como gastado el panel no lo
 * ofrecía: el 4/11 el área terminó asociando un pago de JULIO en su lugar
 * (doc `52088342`). La plataforma tiene que pensar igual que el pipeline.
 *
 * ⚠️ Tres trampas que no hay que "simplificar":
 *
 *  1. **El día sale de `cartera_preventiva_archivo.fecha_archivo`**, nunca de
 *     `cartera_cargas.fecha`: esa es cuándo se BAJÓ el Excel a espera, no cuándo se
 *     cargó.
 *  2. **Solo la ÚLTIMA cartera archivada.** Lo repartido el día de una carga anterior
 *     ya tuvo su oportunidad en la cartera que vino después; liberarlo reabriría la
 *     resaca del 30 de julio. "Última" es la de mayor `fecha_archivo`, no la de mayor
 *     `carga_id` por texto.
 *  3. **El día va en hora Colombia**, no cortando el ISO: `created_at` está en UTC y
 *     un reparto de las 7 p. m. caería al día siguiente.
 *
 * No hay riesgo de contar dos veces: un pago que el pipeline SÍ re-aplicó tiene su
 * asociación viva en `pago_asociaciones`, que se sigue sumando — queda contado una
 * sola vez, con restante 0 igual que antes.
 */
export type UltimaCarga = { cargaId: string | null; dia: string | null };

const diaColombia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" });

/** `YYYY-MM-DD` en hora Colombia de una marca de tiempo. */
export function diaEnColombia(marca: string): string | null {
  const fecha = new Date(marca);
  return Number.isNaN(fecha.getTime()) ? null : diaColombia.format(fecha);
}

/** La última cartera archivada y el día (hora Colombia) en que se archivó. */
export async function fetchUltimaCarga(
  supabase: Admin,
): Promise<{ carga: UltimaCarga; error: string | null }> {
  const { data, error } = await supabase
    .from("cartera_preventiva_archivo")
    .select("carga_id, fecha_archivo")
    .order("fecha_archivo", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { carga: { cargaId: null, dia: null }, error: error.message };
  if (!data) return { carga: { cargaId: null, dia: null }, error: null };
  return {
    carga: {
      cargaId: (data.carga_id as string | null) ?? null,
      dia: data.fecha_archivo ? diaEnColombia(data.fecha_archivo as string) : null,
    },
    error: null,
  };
}

/** ¿Esta fila de `pago_asociaciones_archivo` se repartió el día de la última carga? */
export function esDelDiaDeLaCarga(
  fila: { carga_id: string | null; created_at: string | null },
  carga: UltimaCarga,
): boolean {
  if (!carga.cargaId || !carga.dia || !fila.carga_id || !fila.created_at) return false;
  return fila.carga_id === carga.cargaId && diaEnColombia(fila.created_at) === carga.dia;
}
