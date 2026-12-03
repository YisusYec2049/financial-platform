import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { errorDeBase, rechazo } from "@/lib/errores";

export async function POST(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  const body = await req.json().catch(() => null);
  const identification      = typeof body?.identification === "string" ? body.identification.slice(0, 100) : "";
  const idInscripcionExcluido = typeof body?.id_inscripcion_excluido === "string" ? body.id_inscripcion_excluido.slice(0, 100) : "";

  if (!identification || !idInscripcionExcluido) {
    return rechazo("Falta el documento o el número a descartar", { ruta: "/api/cruce/exceptions/discard-incp", user }, { status: 400, hacer: "Recarga la página y vuelve a intentarlo." });
  }

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("cruce_incp_exclusiones")
    .upsert(
      { identification, id_inscripcion_excluido: idInscripcionExcluido },
      { onConflict: "identification,id_inscripcion_excluido", ignoreDuplicates: true }
    );

  if (error) return errorDeBase(error, { ruta: "/api/cruce/exceptions/discard-incp", user, datos: { identification, id_inscripcion_excluido: idInscripcionExcluido } });

  logAudit({
    user_email: user!.email ?? "unknown",
    action: "discard_incp_candidate",
    filters: { identification, id_inscripcion_excluido: idInscripcionExcluido },
    result_count: 1,
  });

  return NextResponse.json({ success: true });
}
