import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { errorDeBase, rechazo } from "@/lib/errores";
import { fetchMotivos, huellaMotivo, normalizarMotivo } from "@/lib/apartados";

const TIPOS_MARCABLES = ["matricula", "cesantias", "otros"] as const;

export async function POST(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  const body = await req.json().catch(() => null);
  const matchingKey  = body?.matching_key as string | undefined;
  const tipo         = body?.tipo as string | undefined;
  const esPagoUnico  = body?.es_pago_unico === true;
  const nota         = typeof body?.nota === "string" ? body.nota.trim().slice(0, 500) : null;

  if (!matchingKey || !tipo || !TIPOS_MARCABLES.includes(tipo as (typeof TIPOS_MARCABLES)[number])) {
    return rechazo("Falta el pago o la categoría", { ruta: "/api/transactions/mark", user }, { status: 400, hacer: "Recarga la página y vuelve a intentarlo." });
  }
  // Regla #1 (Spec Auto Cartera): "Otros" siempre necesita un motivo, a
  // diferencia de matrícula/cesantías que no lo piden.
  if (tipo === "otros" && !nota) {
    return rechazo("Falta el motivo", { ruta: "/api/transactions/mark", user, datos: { matching_key: matchingKey } }, { status: 400, hacer: "Elige un motivo de la lista o crea uno nuevo." });
  }

  const supabase = createAdminClient();

  // El motivo de "Otros" es una CATEGORÍA, no un comentario: se guarda con el
  // nombre del catálogo, y si es nuevo entra al catálogo acá mismo.
  //
  // 🔴 La normalización y el reuso por huella van también en esta ruta, no solo
  // en el desplegable: si alguien escribe "certificado." —o llama la ruta por su
  // cuenta— tiene que terminar en el "Certificado" que ya existe. Es el defecto
  // que tenía el campo libre, donde esa palabra entró de NUEVE formas y el filtro
  // no servía para nada.
  let motivo: string | null = null;
  if (tipo === "otros") {
    motivo = normalizarMotivo(nota as string).slice(0, 60);
    if (!motivo) {
      return rechazo("Falta el motivo", { ruta: "/api/transactions/mark", user, datos: { matching_key: matchingKey } }, { status: 400, hacer: "Elige un motivo de la lista o crea uno nuevo." });
    }
    const { motivos, catalogoDisponible, error: errMotivos } = await fetchMotivos(supabase);
    if (errMotivos) return errorDeBase({ message: errMotivos }, { ruta: "/api/transactions/mark", user, datos: { matching_key: matchingKey } });

    // Si ya existe uno con la misma huella, manda el nombre que ya está escrito
    // en los demás pagos: así "certificado." no abre una segunda categoría.
    const huella = huellaMotivo(motivo);
    const existente = motivos.find((m) => huellaMotivo(m.nombre) === huella);
    if (existente) motivo = existente.nombre;

    // ⚠️ Meterlo al catálogo es best-effort: lo que importa es que el pago quede
    // apartado. Si esto falla, el motivo igual queda guardado en el pago y la
    // lista lo sigue ofreciendo (viene de los que están en uso).
    if (catalogoDisponible && !existente?.enCatalogo) {
      await supabase
        .from("apartados_motivos")
        .upsert({ nombre: motivo, activo: true, created_by: user.email ?? "unknown" }, { onConflict: "nombre" });
    }
  }

  const { data: tx, error: txError } = await supabase
    .from("consolidated_transactions")
    .select("*")
    .eq("matching_key", matchingKey)
    .maybeSingle();

  if (txError) return errorDeBase(txError, { ruta: "/api/transactions/mark", user, datos: { matching_key: matchingKey } });
  if (!tx) return rechazo("Ese pago ya no está en el consolidado", { ruta: "/api/transactions/mark", user, datos: { matching_key: matchingKey } }, { status: 404, hacer: "Recarga la página: pudo cambiar con la última corrida." });

  const today = new Date().toISOString().slice(0, 10);

  const { error: upsertError } = await supabase
    .from("pagos_apartados")
    .upsert({
      matching_key: matchingKey,
      tipo,
      origen: "manual",
      es_pago_unico: tipo === "matricula" ? esPagoUnico : false,
      fecha_marcada: today,
      fecha_ingreso: tx.registration_date,
      val: null,
      identification: tx.identification,
      payment_date: tx.payment_date,
      transaction_code_1: tx.transaction_code_1,
      transaction_code_2: tx.transaction_code_2,
      email: tx.email,
      payment_method: tx.payment_method,
      program: tx.program,
      phone: tx.phone,
      payment_amount: tx.payment_amount,
      nota: tipo === "otros" ? motivo : nota,
    }, { onConflict: "matching_key" });

  if (upsertError) return errorDeBase(upsertError, { ruta: "/api/transactions/mark", user, datos: { matching_key: matchingKey, tipo } });

  // Aprendizaje de cesantías (§2.2): a futuro, cualquier transacción con esta
  // misma descripción exacta se marca sola. No falla la marca si esto falla.
  if (tipo === "cesantias" && tx.transaction_code_1) {
    const { data: existingPattern } = await supabase
      .from("cesantias_patrones")
      .select("descripcion")
      .eq("descripcion", tx.transaction_code_1)
      .maybeSingle();
    if (!existingPattern) {
      await supabase.from("cesantias_patrones").insert({ descripcion: tx.transaction_code_1 });
    }
  }

  logAudit({
    user_email: user.email ?? "unknown",
    action: "mark_apartado",
    filters: { matching_key: matchingKey, tipo, es_pago_unico: esPagoUnico, nota },
    result_count: 1,
  });

  return NextResponse.json({ success: true });
}
