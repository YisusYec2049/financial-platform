import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { errorDeBase } from "@/lib/errores";
import { sanitizeSearch } from "@/lib/search";

export async function GET(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  const { searchParams } = new URL(req.url);
  const search          = sanitizeSearch(searchParams.get("search"));
  const excepcionMotivo = searchParams.get("excepcion_motivo")?.slice(0, 100) || "";
  const incpCorreo      = searchParams.get("incp_correo")?.slice(0, 100) || "";
  const paymentMethod   = searchParams.get("payment_method")?.slice(0, 100) || "";
  const payFrom         = searchParams.get("pay_from") || "";
  const payTo           = searchParams.get("pay_to") || "";
  const regFrom         = searchParams.get("reg_from") || "";
  const regTo           = searchParams.get("reg_to") || "";

  const supabase = createAdminClient();
  const MAX_ROWS = 50_000;
  const BATCH = 1000;
  let allData: Record<string, unknown>[] = [];
  let from = 0;

  while (allData.length < MAX_ROWS) {
    const remaining = MAX_ROWS - allData.length;
    const batchSize = Math.min(BATCH, remaining);

    let query = supabase
      .from("cruce_cartera")
      .select("*")
      // Mismo criterio que GET /api/cruce/exceptions (ver comentario allí).
      .or("estado_cruce.eq.pendiente,estado_cruce.eq.no_identificable")
      .not("excepcion_motivo", "is", null)
      .order("payment_date", { ascending: false })
      // Desempate obligatorio (ver cartera-preventiva/download): sin columna única
      // al final del orden, el corte entre lotes pierde filas en silencio.
      .order("matching_key", { ascending: true })
      .range(from, from + batchSize - 1);

    if (search) {
      query = query.or(
        `identification.ilike.%${search}%,transaction_code_1.ilike.%${search}%,email.ilike.%${search}%,matching_key.ilike.%${search}%`
      );
    }
    // Valor especial del dropdown: no es un excepcion_motivo, filtra por estado.
    if (excepcionMotivo === "no_identificable") {
      query = query.eq("estado_cruce", "no_identificable");
    } else if (excepcionMotivo) {
      query = query.eq("excepcion_motivo", excepcionMotivo);
    }
    if (incpCorreo) {
      query = query.or(`incp.ilike.%${incpCorreo}%,correo_2.ilike.%${incpCorreo}%`);
    }
    if (paymentMethod) {
      query = paymentMethod.endsWith("%")
        ? query.ilike("payment_method", paymentMethod)
        : query.eq("payment_method", paymentMethod);
    }
    if (payFrom) query = query.gte("payment_date", payFrom);
    if (payTo)   query = query.lte("payment_date", payTo);
    if (regFrom) query = query.gte("registration_date", regFrom);
    if (regTo)   query = query.lte("registration_date", regTo);

    const { data, error } = await query;
    if (error) return errorDeBase(error, { ruta: "/api/cruce/exceptions/download", user, lectura: true });
    if (!data || data.length === 0) break;

    allData = allData.concat(data);
    if (data.length < batchSize) break;
    from += batchSize;
  }

  const truncated = allData.length >= MAX_ROWS;

  const seen = new Set<string>();
  const deduped = allData.filter((row) => {
    const key = row.matching_key as string;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  await logAudit({
    user_email: user.email ?? "unknown",
    action: "download",
    filters: { search, excepcionMotivo, incpCorreo, paymentMethod, payFrom, payTo, regFrom, regTo, view: "cruce_excepciones" },
    result_count: deduped.length,
  });

  return NextResponse.json({ data: deduped, count: deduped.length, truncated });
}
