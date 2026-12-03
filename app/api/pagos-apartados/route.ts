import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { errorDeBase, rechazo } from "@/lib/errores";
import { sanitizeSearch } from "@/lib/search";
import { partirCategoria } from "@/lib/apartados";

export async function GET(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  const { searchParams } = new URL(req.url);
  const search   = sanitizeSearch(searchParams.get("search"));
  const tipo     = searchParams.get("tipo")?.slice(0, 80) || "";
  const regFrom  = searchParams.get("reg_from") || "";
  const regTo    = searchParams.get("reg_to") || "";
  const page     = Math.max(1, parseInt(searchParams.get("page") || "1"));
  const pageSize = 100;
  const offset   = (page - 1) * pageSize;

  const supabase = createAdminClient();

  // Los números de las tarjetas por tipo (rediseño): el total de cada tipo, SIN los
  // filtros de la pantalla — dicen cuánto hay en cada caja, no cuánto coincide.
  // Los motivos de "Otros" ya traen su conteo en /api/pagos-apartados/motivos.
  if (searchParams.get("solo_conteos") === "1") {
    const TIPOS = ["matricula", "cesantias", "pago_llave", "numeros_uc", "cheque", "otros"];
    const contar = (t?: string) => {
      const q = supabase.from("pagos_apartados").select("matching_key", { count: "exact", head: true });
      return t ? q.eq("tipo", t) : q;
    };
    const respuestas = await Promise.all([contar(), ...TIPOS.map((t) => contar(t))]);
    const fallo = respuestas.find((r) => r.error);
    if (fallo?.error) return errorDeBase(fallo.error, { ruta: "/api/pagos-apartados", user, lectura: true, datos: { conteos: true } });
    const conteos: Record<string, number> = { "": respuestas[0].count ?? 0 };
    TIPOS.forEach((t, i) => { conteos[t] = respuestas[i + 1].count ?? 0; });
    return NextResponse.json({ conteos });
  }

  let query = supabase
    .from("pagos_apartados")
    .select("*", { count: "exact" });

  if (search) {
    query = query.or(
      `identification.ilike.%${search}%,transaction_code_1.ilike.%${search}%,email.ilike.%${search}%,nota.ilike.%${search}%,matching_key.ilike.%${search}%`
    );
  }

  if (tipo) {
    // El filtro puede venir como `otros:Certificado`: ahí el motivo es parte de
    // la categoría y se compara contra `nota`.
    const { tipo: tipoBase, motivo } = partirCategoria(tipo);
    query = query.eq("tipo", tipoBase);
    if (motivo) query = query.eq("nota", motivo);
  }
  if (regFrom) query = query.gte("fecha_ingreso", regFrom);
  if (regTo)   query = query.lte("fecha_ingreso", regTo);

  query = query
    .order("fecha_marcada", { ascending: false })
    // Desempate obligatorio (ver GET /api/cruce): sin columna única al final del
    // orden, hay filas que no salen en ninguna página. pagos_apartados NO tiene
    // `id`; su PK es matching_key.
    .order("matching_key", { ascending: true })
    .range(offset, offset + pageSize - 1);

  const { data, error, count } = await query;

  if (error) return errorDeBase(error, { ruta: "/api/pagos-apartados", user, lectura: true });

  logAudit({
    user_email: user.email ?? "unknown",
    action: "query",
    filters: { search, tipo, regFrom, regTo, page, view: "pagos_apartados" },
    result_count: count ?? 0,
  });

  return NextResponse.json({ data, count, page, pageSize });
}

export async function PATCH(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  const body = await req.json().catch(() => null);
  const matchingKey  = body?.matching_key as string | undefined;
  const incpResuelto = typeof body?.incp_resuelto === "string" ? body.incp_resuelto : null;

  if (!matchingKey) {
    return rechazo("Falta el pago", { ruta: "/api/pagos-apartados", user }, { status: 400, hacer: "Recarga la página y vuelve a intentarlo." });
  }

  const supabase = createAdminClient();

  const { data: existing, error: fetchError } = await supabase
    .from("pagos_apartados")
    .select("tipo")
    .eq("matching_key", matchingKey)
    .maybeSingle();

  if (fetchError) return errorDeBase(fetchError, { ruta: "/api/pagos-apartados", user, datos: { matching_key: matchingKey, accion: "incp" } });
  if (existing?.tipo === "cheque") {
    return rechazo("Los cheques no vuelven al proceso", { ruta: "/api/pagos-apartados", user, datos: { matching_key: matchingKey } }, { status: 400, hacer: "Un cheque no tiene INCP editable: solo se descarga." });
  }

  const { error, data } = await supabase
    .from("pagos_apartados")
    .update({ incp_resuelto: incpResuelto })
    .eq("matching_key", matchingKey)
    .select("matching_key");

  if (error) return errorDeBase(error, { ruta: "/api/pagos-apartados", user, datos: { matching_key: matchingKey, accion: "incp" } });

  logAudit({
    user_email: user.email ?? "unknown",
    action: "update",
    filters: { matching_key: matchingKey, incp_resuelto: incpResuelto, view: "pagos_apartados" },
    result_count: data?.length ?? 0,
  });

  return NextResponse.json({ success: true });
}

export async function DELETE(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  const { searchParams } = new URL(req.url);
  const matchingKey = searchParams.get("matching_key");

  if (!matchingKey) {
    return rechazo("Falta el pago", { ruta: "/api/pagos-apartados", user }, { status: 400, hacer: "Recarga la página y vuelve a intentarlo." });
  }

  const supabase = createAdminClient();
  const { error, data } = await supabase
    .from("pagos_apartados")
    .delete()
    .eq("matching_key", matchingKey)
    .select("matching_key");

  if (error) return errorDeBase(error, { ruta: "/api/pagos-apartados", user, datos: { matching_key: matchingKey, accion: "desmarcar" } });

  logAudit({
    user_email: user.email ?? "unknown",
    action: "delete",
    filters: { matching_key: matchingKey, view: "pagos_apartados" },
    result_count: data?.length ?? 0,
  });

  return NextResponse.json({ success: true });
}
