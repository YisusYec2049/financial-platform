/**
 * El aviso de error que ve la persona. Lo arma el servidor (lib/errores.ts) o, si
 * la respuesta no lo trae, este archivo a partir del status — así una ruta vieja
 * que todavía devuelve `{ error }` crudo también sale con origen.
 *
 * Siempre dice tres cosas: qué pasó, si el cambio se guardó o no, y qué hacer.
 * Nunca el texto técnico de la base: ese queda en `audit_logs` bajo el `codigo`.
 */
export type Origen = "usuario" | "base" | "servidor" | "archivo" | "conexion" | "desconocido";

export interface Aviso {
  origen: Origen;
  titulo: string;
  que: string;
  hacer: string;
  /** true: se guardó · false: no se guardó · null: no se sabe (hay que revisar antes de repetir). */
  guardado: boolean | null;
  /** El mismo código queda en audit_logs: con una captura del área se encuentra el error exacto. */
  codigo?: string;
}

export class ErrorConAviso extends Error {
  aviso: Aviso;
  constructor(aviso: Aviso) {
    super(aviso.titulo);
    this.name = "ErrorConAviso";
    this.aviso = aviso;
  }
}

const ORIGENES: Origen[] = ["usuario", "base", "servidor", "archivo", "conexion", "desconocido"];

function esAviso(x: unknown): x is Aviso {
  const a = x as Aviso | null;
  return !!a && typeof a === "object" && ORIGENES.includes(a.origen) && typeof a.titulo === "string";
}

/** Un aviso de "lo que hizo la persona" armado en la pantalla, antes de pedir nada. */
export function avisoUsuario(titulo: string, hacer = ""): Aviso {
  return { origen: "usuario", titulo, que: "No se movió nada.", hacer, guardado: false };
}

/**
 * Para el `if (!res.ok) throw …` de cada handler. Si la ruta ya manda `aviso`, se usa
 * tal cual; si no (rutas que todavía no se pasaron), se deduce lo poco que se puede.
 */
export function errorDeRespuesta(res: Response, json: unknown, porDefecto: string): ErrorConAviso {
  const j = (json ?? {}) as { aviso?: unknown; error?: unknown };
  if (esAviso(j.aviso)) return new ErrorConAviso(j.aviso);
  const texto = typeof j.error === "string" && j.error.trim() ? j.error : porDefecto;

  if (res.status === 401) {
    return new ErrorConAviso({
      origen: "usuario", titulo: "Se cerró tu sesión",
      que: "Tu cambio no se guardó.", hacer: "Vuelve a entrar y repítelo.", guardado: false,
    });
  }
  if (res.status >= 502 && res.status <= 504) return new ErrorConAviso(avisoSinRespuesta());
  if (res.status >= 500) {
    return new ErrorConAviso({
      origen: "base", titulo: "La base de datos devolvió un error",
      que: "Tu cambio no se guardó. No es nada que hayas hecho.",
      hacer: "Espera unos segundos y vuelve a intentarlo. Si sigue pasando, avisa con una captura.",
      guardado: false,
    });
  }
  // 4xx: la ruta rechazó lo pedido, y su texto ya es para la persona.
  return new ErrorConAviso({ origen: "usuario", titulo: texto, que: "No se movió nada.", hacer: "", guardado: false });
}

function avisoSinRespuesta(): Aviso {
  return {
    origen: "desconocido", titulo: "La plataforma tardó demasiado en responder",
    que: "No sabemos si tu cambio alcanzó a guardarse.",
    hacer: "Espera a que la pantalla se actualice y revisa antes de repetirlo, para no aplicarlo dos veces.",
    guardado: null,
  };
}

/** Para el `catch (err)` de cada handler: todo lo que no fue un rechazo de la ruta. */
export function avisoDe(err: unknown): Aviso {
  if (err instanceof ErrorConAviso) return err.aviso;
  // `fetch` revienta con TypeError cuando no hubo conexión: el pedido ni salió.
  if (err instanceof TypeError) {
    return {
      origen: "conexion", titulo: "No hubo conexión con la plataforma",
      que: "Tu cambio no se guardó.", hacer: "Revisa tu internet y vuelve a intentarlo.", guardado: false,
    };
  }
  // `res.json()` revienta con SyntaxError cuando lo que volvió no es JSON: una página
  // de error de Vercel por tiempo agotado. El pedido sí llegó, y pudo haberse guardado.
  if (err instanceof SyntaxError) return avisoSinRespuesta();
  return {
    origen: "desconocido", titulo: "No sabemos qué pasó",
    que: "No sabemos si tu cambio se guardó.",
    hacer: "Recarga la página y revisa antes de repetirlo. Si sigue pasando, avisa con una captura.",
    guardado: null,
  };
}
