import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireAuth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { errorDeBase } from "@/lib/errores";
import { sanitizeSearch } from "@/lib/search";
import { fetchRenglonesCompartidos, expandirRenglones, matchingKeysPorPersona, orMatchingKeys } from "@/lib/pagoCompartido";

export async function GET(req: NextRequest) {
  const { user, response } = await requireAuth(req);
  if (response) return response;

  const { searchParams } = new URL(req.url);
  const search        = sanitizeSearch(searchParams.get("search"));
  const paymentMethod = searchParams.get("payment_method")?.slice(0, 100) || "";
  const payFrom       = searchParams.get("pay_from") || "";
  const payTo         = searchParams.get("pay_to") || "";
  const regFrom       = searchParams.get("reg_from") || "";
  const regTo         = searchParams.get("reg_to") || "";
  const sinCrucePreventiva = searchParams.get("sin_cruce_preventiva") === "1";
  const wompiTipo     = searchParams.get("wompi_tipo") || "";
  const page          = Math.max(1, parseInt(searchParams.get("page") || "1"));
  const pageSize      = 100;
  const offset        = (page - 1) * pageSize;

  const supabase = createAdminClient();
  let query = supabase
    .from("cruce_cartera")
    .select("*", { count: "exact" })
    // Solo cruzadas. Los no_identificable (de cualquier banco, WOMPI incluido) los
    // marcó una persona a mano y se quedan en la tab Excepciones — el pipeline ya
    // no cierra WOMPI solo, así que no llenan la pantalla y ahí es donde se
    // vuelven a mirar si algún día su documento empieza a cruzar (spec 23/07 §4).
    .eq("estado_cruce", "cruzado");

  if (search) {
    // Buscar por el documento (o el INCP) de la SEGUNDA persona de un pago
    // compartido tiene que encontrar el pago — es el uso principal de esa entrega:
    // el área llega por ahí, no por el pagador. `cruce_cartera.identification` es
    // el del pagador y nada más, así que esas llaves se resuelven aparte y se
    // suman al mismo `.or()`.
    const { keys, error: keysError } = await matchingKeysPorPersona(supabase, search);
    if (keysError) return errorDeBase({ message: keysError }, { ruta: "/api/cruce", user, lectura: true });
    const porPersona = orMatchingKeys(keys);
    query = query.or(
      `identification.ilike.%${search}%,transaction_code_1.ilike.%${search}%,email.ilike.%${search}%,matching_key.ilike.%${search}%`
      + (porPersona ? `,${porPersona}` : "")
    );
  }

  if (paymentMethod) {
    if (paymentMethod.endsWith("%")) {
      query = query.ilike("payment_method", paymentMethod);
    } else {
      query = query.eq("payment_method", paymentMethod);
    }
  }

  if (payFrom) query = query.gte("payment_date", payFrom);
  if (payTo)   query = query.lte("payment_date", payTo);
  if (regFrom) query = query.gte("registration_date", regFrom);
  if (regTo)   query = query.lte("registration_date", regTo);

  if (sinCrucePreventiva) {
    query = query
      .eq("estado_cruce", "cruzado")
      .not("incp", "is", null)
      .neq("incp", "")
      .or("cruce.is.null,cruce.eq.");
  }

  // Filtro 2 (spec Wompi-Placetopay): solo se envía cuando el Filtro 1 = "Wompi"
  if (wompiTipo === "automatico") {
    query = query.not("metodo_de_pago", "is", null).neq("metodo_de_pago", "PAGOS MANUALES");
  } else if (wompiTipo === "manual") {
    query = query.eq("metodo_de_pago", "PAGOS MANUALES");
  }

  query = query
    .order("payment_date", { ascending: false })
    // Desempate obligatorio: sin una columna única al final del orden, las páginas
    // dejan de ser un corte estable — unas filas salen en dos páginas y otras no
    // salen en ninguna. Medido el 2026-08-05 pasando página por página: se veían
    // 1.231 de 1.273 pagos, o sea que había decenas que NADIE podía ver desde la
    // pantalla (el número cambia en cada medición, según cómo caigan los empates).
    .order("matching_key", { ascending: true })
    .range(offset, offset + pageSize - 1);

  const { data, error, count } = await query;

  if (error) return errorDeBase(error, { ruta: "/api/cruce", user, lectura: true });

  // Se pagina POR PAGO y se expande después, nunca al revés: la cantidad de
  // renglones no se sabe sin resolver el reparto de cada pago, y una paginación que
  // no puede contar sus filas es exactamente lo que perdía filas en silencio el 5 de
  // agosto. Consecuencia aceptada: una página puede traer más renglones que su
  // tamaño — lo que no puede pasar es que un renglón se pierda o se repita.
  const pagos = (data ?? []).map((r) => ({
    matching_key: r.matching_key as string,
    identification: (r.identification as string) ?? null,
    payment_amount: r.payment_amount as number | null,
  }));
  const { renglones, error: renglonesError } = await fetchRenglonesCompartidos(supabase, pagos);
  if (renglonesError) return errorDeBase({ message: renglonesError }, { ruta: "/api/cruce", user, lectura: true });
  const expandidas = expandirRenglones(data ?? [], renglones);

  logAudit({
    user_email: user.email ?? "unknown",
    action: "query",
    filters: { search, paymentMethod, payFrom, payTo, regFrom, regTo, sinCrucePreventiva, wompiTipo, page, view: "cruce" },
    result_count: count ?? 0,
  });

  // `count` sigue contando PAGOS (es lo que pagina); `renglones` es cuántas filas
  // trae esta página, para que el contador pueda decirlo sin que parezca un error.
  return NextResponse.json({
    data: expandidas,
    count,
    page,
    pageSize,
    renglones: expandidas.length,
    compartidos: renglones.size,
  });
}
