"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import "@/styles/rediseno/cargar.css";
import AvisoError from "@/components/AvisoError";
import { avisoDe, errorDeRespuesta, type Aviso } from "@/lib/aviso";
import {
  BUCKET,
  ETIQUETA_FUENTE,
  FUENTES_BANCOS,
  FUENTES_CRUCE,
  PAYU_PAR,
  REVISION,
  avisoDeCuenta,
  nuevoIdSoltado,
  nuevoLote,
  type Fuente,
} from "@/lib/fuentes";

/* ────────────────────────────────────────────────────────────────────────────
   Tipos
   ──────────────────────────────────────────────────────────────────────────── */

type EstadoSubida = "pendiente" | "subiendo" | "listo" | "error";

/** Un archivo que alguien soltó en una caja y todavía no se sube. */
interface Preparado {
  id: string;
  file: File;
  /** La caja donde se soltó. Ya no se elige ni se adivina: la caja ES la fuente. */
  fuente: string;
  huella: string;
  /** El contenido ya se procesó antes (§5 de la spec original). */
  repetido: Repetido | null;
  confirmadoRepetido: boolean;
  /** El nombre dice otra cuenta de Bancolombia (§4). */
  avisoCuenta: string | null;
  confirmadoCuenta: boolean;
  /**
   * Dónde quedó la copia del apartado de revisión, o `null` si no se pudo
   * dejar ahí. Es lo que se **mueve** a la bandeja al apretar Subir.
   */
  rutaRevision: string | null;
  /** El veredicto del pipeline sobre este archivo, desde que se soltó. */
  revision: Revision | null;
  estado: EstadoSubida;
  error: string;
}

interface Repetido {
  huella: string;
  procesado_at: string;
  pagos_nuevos: number | null;
  nombre: string;
  fuente: string;
  resultado: string;
}

/**
 * El veredicto del pipeline sobre un archivo recién soltado.
 *
 * 🔴 **Los tres primeros los decide el pipeline, no esta pantalla** (§3 de la
 * spec): acá no hay ninguna lista de hojas, columnas ni nombres esperados. Los
 * otros dos son estados de esta app: mientras se espera la respuesta, y cuando
 * no se pudo preguntar.
 */
type Veredicto = "ok" | "archivo_incorrecto" | "formato_incorrecto" | "revisando" | "sin_revisar";

const VEREDICTOS_DEL_PIPELINE = ["ok", "archivo_incorrecto", "formato_incorrecto"] as const;

interface Revision {
  estado: Veredicto;
  /** Las filas que leyó. Es lo que delata un archivo cortado a la mitad. */
  filas: number | null;
  /** Cómo se llama el archivo que esa caja espera. Viene escrito del pipeline. */
  espera: string | null;
}

/**
 * Lo que devuelve `/api/cruce/trigger/status`, que es el estado completo del
 * carril del pipeline. Solo se nombran los dos campos que esta pantalla mira.
 */
interface EstadoCorrida {
  status: string;          // idle | running | done | error
  exit_code: number | null;
}

interface ArchivoPendiente {
  ruta: string;
  fuente: string;
  nombre: string;
  lote: string;
  tamano: number | null;
  subido_at: string | null;
  subido_por: string | null;
}

interface Procesado {
  id: number;
  fuente: string;
  nombre: string;
  tamano_bytes: number | null;
  origen: string;
  lote: string | null;
  subido_por: string | null;
  procesado_at: string;
  filas_leidas: number | null;
  pagos_nuevos: number | null;
  resultado: string;
  detalle: string | null;
}

/* ────────────────────────────────────────────────────────────────────────────
   Helpers
   ──────────────────────────────────────────────────────────────────────────── */

/**
 * El código con el que `sync_cartera.py` **frena** la corrida a propósito
 * cuando un archivo de cruce se subió y no se pudo leer (`SALIDA_CRUCE_ILEGIBLE`).
 *
 * 🔴 No es un número inventado ni intercambiable con el fallo genérico (`1`):
 * existe justamente para que esta pantalla pueda decir dos cosas distintas. Una
 * corrida frenada no procesa **ningún** pago, y hasta hoy se leía igual que una
 * corrida sin trabajo — el caso del 21 de septiembre, con 188 pagos esperando
 * dos horas detrás de un *"No entró ningún archivo nuevo"*.
 */
const SALIDA_CRUCE_ILEGIBLE = 3;



function fmtTamano(b: number | null): string {
  if (b == null) return "—";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtFecha(v: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  if (isNaN(d.getTime())) return v;
  // Hora de Colombia, no la del navegador: `procesado_at` viene en UTC y una
  // corrida de la noche se vería un día corrida.
  return d.toLocaleString("es-CO", {
    timeZone: "America/Bogota",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * El texto que ve el área debajo del nombre del archivo.
 *
 * 🔴 **Los dos textos en rojo van EXACTOS, palabra por palabra.** Los dictó el
 * usuario el 2026-09-21 y ya se reescribieron una vez por cuenta propia. Lo
 * único variable es el nombre después de *"se espera el archivo"*, y sale del
 * campo `espera` que manda el pipeline — **no se arma acá**: en la caja de
 * Cartera se suben dos archivos distintos (la normal y la Preventiva, las dos
 * válidas) y por eso ahí el texto dice "CARTERA" a secas.
 *
 * La diferencia entre los dos rojos, para saber qué está diciendo cada uno:
 * *"Archivo incorrecto"* = esto no es el archivo de esta caja, subieron otra
 * cosa; *"Formato del archivo incorrecto"* = sí es el archivo, pero le
 * cambiaron algo adentro y hay que corregirlo.
 */
function textoRevision(r: Revision): string {
  switch (r.estado) {
    case "revisando":
      return "Revisando…";
    case "ok":
      return r.filas != null ? `Listo · ${r.filas.toLocaleString("es-CO")} filas` : "Listo";
    case "archivo_incorrecto":
      return r.espera
        ? `Archivo incorrecto, se espera el archivo ${r.espera}`
        : "Archivo incorrecto.";
    case "formato_incorrecto":
      return "Formato del archivo incorrecto, por favor corregir.";
    default:
      return "No se pudo revisar";
  }
}

const esRojo = (r: Revision | undefined): boolean =>
  r?.estado === "archivo_incorrecto" || r?.estado === "formato_incorrecto";

/**
 * Los colores de la tarjeta de un archivo que ya está en la entrada.
 *
 * ⚠️ **Sin revisión la tarjeta va NEUTRA, no verde.** Antes del semáforo todas
 * eran verdes, porque el verde decía "ya está en la entrada"; desde hoy el
 * verde dice **"lo revisó el pipeline y sirve"**, y dejarlo puesto sobre un
 * archivo sin revisar sería exactamente el semáforo que miente en verde que
 * este cambio viene a evitar. Pasa de verdad: al recargar la página, los
 * archivos que ya estaban ahí no tienen veredicto (§4.4 — se revisa una sola
 * vez, al subir).
 */

async function huellaDe(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/* ────────────────────────────────────────────────────────────────────────────
   Una caja: su propia zona de arrastre, con el nombre de la fuente encima.
   La caja donde se suelta el archivo ES la fuente — no hay desplegable ni se
   adivina por el nombre (§1 y §6.1 de la spec: la misma fuente llega con
   nombres completamente distintos, `stripe.csv` y `unified_payments (43).csv`
   son el mismo banco).

   ⚠️ Vive a nivel de módulo a propósito. Definida dentro de la vista sería un
   componente nuevo en cada render, y React remontaría las 13 cajas cada vez que
   cambia cualquier cosa — perdiendo el resaltado del arrastre y el input.
   ──────────────────────────────────────────────────────────────────────────── */

const ICO_CRUCE = (
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9 14h6M9 17h4" />
  </>
);
const ICO_BANCO = (
  <>
    <path d="M3 10h18" /><path d="M5 10v8M10 10v8M14 10v8M19 10v8" /><path d="M3 21h18" /><path d="m12 3 9 5H3z" />
  </>
);

/** El color de la línea de detalle de un archivo, según su veredicto. */
function claseDetalle(r: Revision | null | undefined): string {
  if (!r) return "";
  if (esRojo(r)) return "mal";
  if (r.estado === "revisando") return "late";
  if (r.estado === "ok") return "ok";
  return "";
}

function Caja({
  fuente,
  nota,
  esperando,
  enCaja,
  revisiones,
  corriendo,
  quitando,
  onSoltar,
  onQuitarPreparado,
  onEditarPreparado,
  onQuitarDeposito,
}: {
  fuente: Fuente;
  nota?: string;
  esperando: ArchivoPendiente[];
  enCaja: Preparado[];
  /** El veredicto de cada archivo de la entrada, por su ruta en el depósito. */
  revisiones: Record<string, Revision>;
  corriendo: boolean;
  quitando: string | null;
  onSoltar: (files: FileList | File[], fuente: string) => void;
  onQuitarPreparado: (id: string) => void;
  onEditarPreparado: (id: string, cambios: Partial<Preparado>) => void;
  onQuitarDeposito: (ruta: string) => void;
}) {
  const [sobre, setSobre] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const esCruce = FUENTES_CRUCE.some((f) => f.value === fuente.value);
  const icono = esCruce ? ICO_CRUCE : ICO_BANCO;

  // El estado de la caja sale del peor de sus archivos: rojo > aviso sin confirmar >
  // revisándose > listo para subir > esperando en la bandeja.
  const revs = [...enCaja.map((p) => p.revision ?? undefined), ...esperando.map((a) => revisiones[a.ruta])];
  const sinConfirmar = enCaja.some((p) => (p.avisoCuenta && !p.confirmadoCuenta) || (p.repetido && !p.confirmadoRepetido));
  const estado = revs.some(esRojo) ? "mal"
    : sinConfirmar ? "avisa"
    : revs.some((r) => r?.estado === "revisando") ? "revisa"
    : enCaja.length ? "lista"
    : esperando.length ? "entrada" : "";
  const vacia = !enCaja.length && !esperando.length;

  return (
    <div
      className={`caja ${estado} ${sobre ? "sobre" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setSobre(true); }}
      onDragLeave={() => setSobre(false)}
      onDrop={(e) => {
        e.preventDefault();
        setSobre(false);
        onSoltar(e.dataTransfer.files, fuente.value);
      }}
    >
      {/* Toda la caja se aprieta para elegir el archivo (Fitts): el botón la cubre. */}
      <button className="tocar" type="button" onClick={() => inputRef.current?.click()} aria-label={`Elegir un archivo para ${fuente.label}`}>
        Elegir archivo
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) onSoltar(e.target.files, fuente.value);
          e.target.value = "";
        }}
      />
      <span className="ico"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icono}</svg></span>
      <svg className="agua" width="120" height="120" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icono}</svg>
      <span className="t">{fuente.label}</span>
      {vacia && <span className="vacio">Suelta el archivo aquí</span>}
      {nota && <span className="par">{nota}</span>}

      {!vacia && (
        <div className="archs">
          {/* Lo que se acaba de soltar y todavía no se sube */}
          {enCaja.map((p) => {
            const detalle = p.estado === "subiendo" ? "Subiendo…"
              : p.estado === "error" ? p.error
              : p.revision ? textoRevision(p.revision)
              : `Listo para subir · ${fmtTamano(p.file.size)}`;
            const clase = p.estado === "error" ? "mal" : p.estado === "subiendo" ? "late" : claseDetalle(p.revision);
            return (
              <div key={p.id} className="archs">
                <span className="arch">
                  <span className="f" title={p.file.name}>{p.file.name}</span>
                  <span className={`s ${clase}`}>{detalle}</span>
                  <button className="x" type="button" onClick={() => onQuitarPreparado(p.id)} disabled={p.estado === "subiendo"} title="Quitar de la caja" aria-label={`Quitar ${p.file.name}`}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                  </button>
                </span>
                {p.avisoCuenta && (
                  <label className="conf">
                    <input type="checkbox" checked={p.confirmadoCuenta} onChange={(e) => onEditarPreparado(p.id, { confirmadoCuenta: e.target.checked })} />
                    <span>{p.avisoCuenta} Sí, va aquí.</span>
                  </label>
                )}
                {p.repetido && (
                  <label className="conf">
                    <input type="checkbox" checked={p.confirmadoRepetido} onChange={(e) => onEditarPreparado(p.id, { confirmadoRepetido: e.target.checked })} />
                    <span>
                      Ya se procesó el {fmtFecha(p.repetido.procesado_at)}
                      {p.repetido.pagos_nuevos != null && ` y dejó ${p.repetido.pagos_nuevos} pago(s)`}. Subirlo de nuevo igual.
                    </span>
                  </label>
                )}
              </div>
            );
          })}

          {/* Lo que ya está en la entrada esperando la próxima corrida. 🔴 El rojo
              AVISA, no bloquea: se reemplaza con la ✕. El freno del pipeline ya
              protege la plata. */}
          {esperando.map((a) => {
            const rev = revisiones[a.ruta];
            const base = `Esperando a procesarse${a.lote ? ` · lote ${a.lote}` : ""} · ${fmtTamano(a.tamano)}`;
            return (
              <span key={a.ruta} className="arch">
                <span className="f" title={a.nombre}>{a.nombre}</span>
                <span className={`s ${rev ? claseDetalle(rev) : "ok"}`}>{rev && rev.estado !== "ok" ? textoRevision(rev) : base}</span>
                <button
                  className="x"
                  type="button"
                  onClick={() => onQuitarDeposito(a.ruta)}
                  disabled={quitando !== null || corriendo}
                  title={corriendo ? "Hay una corrida en curso" : "Quitar de la bandeja antes de procesarlo"}
                  aria-label={`Quitar ${a.nombre}`}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
   Vista
   ──────────────────────────────────────────────────────────────────────────── */

export default function CargarArchivosView() {
  const [preparados, setPreparados] = useState<Preparado[]>([]);
  const [leyendo, setLeyendo] = useState(false);
  const [subiendo, setSubiendo] = useState(false);
  const [mensaje, setMensaje] = useState("");
  const [error, setError] = useState<Aviso | null>(null);

  const [pendientes, setPendientes] = useState<ArchivoPendiente[]>([]);
  const [quitando, setQuitando] = useState<string | null>(null);
  /** El veredicto de cada archivo, por su ruta en el depósito (§4). */
  const [revisiones, setRevisiones] = useState<Record<string, Revision>>({});

  const [procesados, setProcesados] = useState<Procesado[]>([]);
  const [totalProcesados, setTotalProcesados] = useState(0);
  const [soloErrores, setSoloErrores] = useState(false);

  const [corriendo, setCorriendo] = useState(false);
  const [resultadoCorrida, setResultadoCorrida] = useState("");
  /** El mensaje de arriba es de una corrida que falló o se frenó: va en rojo. */
  const [corridaFallo, setCorridaFallo] = useState(false);
  /** Al terminar bien: ✓ Listo un segundo, y después el paso siguiente (Mirar en el consolidado). */
  const [fase, setFase] = useState<"nada" | "listo" | "terminado">("nada");

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Hay una corrida pedida o en marcha: frena el doble clic antes de que se pinte el botón apagado. */
  const enCursoRef = useRef(false);
  const corridaDesdeRef = useRef<number>(0);

  /* ── Datos del servidor ─────────────────────────────────────────────────── */

  const fetchPendientes = useCallback(async () => {
    try {
      const res = await fetch("/api/archivos/pendientes");
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo leer el depósito");
      setPendientes(json.archivos ?? []);
    } catch (e) {
      setError(avisoDe(e));
    }
  }, []);

  const fetchProcesados = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (soloErrores) params.set("solo_errores", "1");
      const res = await fetch(`/api/archivos/procesados?${params}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "No se pudo leer el registro");
      setProcesados(json.data ?? []);
      setTotalProcesados(json.total ?? 0);
    } catch {
      // El registro es informativo: si falla, la pantalla sigue sirviendo para subir.
    }
  }, [soloErrores]);

  // ⚠️ Con IIFE `async` adentro, no llamando la función directo: el lint de este
  // proyecto rechaza llamar desde el cuerpo de un efecto a algo que hace
  // `setState`, incluso si el `setState` va después de un `await`.
  useEffect(() => {
    (async () => { await fetchPendientes(); })();
  }, [fetchPendientes]);

  useEffect(() => {
    (async () => { await fetchProcesados(); })();
  }, [fetchProcesados]);

  /* ── La corrida ─────────────────────────────────────────────────────────── */

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  /**
   * Se llama cuando el carril del pipeline deja de estar `running`, con el
   * estado completo que devolvió el servidor.
   *
   * 🔴 **"Ya no está corriendo" NO es "terminó bien".** Hasta hoy el mensaje
   * salía de contar archivos nuevos en el registro, así que una corrida que
   * reventó a los 3 segundos decía *"No entró ningún archivo nuevo"* — que se
   * lee como "no había nada que hacer". Lo que distingue las dos es el código
   * de salida, y ya viene en el estado: no hace falta ninguna consulta nueva.
   *
   * ⚠️ En el caso del freno **no se averigua cuál archivo fue**: el pipeline ya
   * lo anotó en `archivos_procesados` con `resultado = "error"` y su motivo, y
   * aparece solo en la lista de abajo con la recarga que ya se hace acá.
   */
  const alTerminar = useCallback(async (estado: EstadoCorrida | null) => {
    stopPolling();
    setCorriendo(false);
    await Promise.all([fetchPendientes(), fetchProcesados()]);

    // ⚠️ Los archivos que frenaron la corrida SIGUEN en pendientes, a propósito:
    // es lo que deja reemplazarlos. La lista de arriba no se vacía, y está bien.
    const fallo =
      estado?.status === "error" || (estado?.exit_code != null && estado.exit_code !== 0);
    if (fallo) {
      setCorridaFallo(true);
      setResultadoCorrida("");
      setError(estado?.exit_code === SALIDA_CRUCE_ILEGIBLE
        ? {
            origen: "archivo", titulo: "La corrida se frenó: un archivo de cruce no se pudo leer",
            que: "No se procesó ningún pago. Los archivos siguen en la bandeja.",
            hacer: "Mira la lista de abajo: el archivo en rojo dice por qué. Quítalo, sube el correcto y vuelve a procesar.",
            guardado: false,
          }
        : {
            origen: "servidor", titulo: "La corrida terminó con errores",
            que: "Puede que parte de los archivos no se haya procesado.",
            hacer: `Revisa la lista de abajo. Si no hay nada en rojo, avisa con una captura (salida ${estado?.exit_code ?? "?"}).`,
            guardado: null,
          });
      return;
    }
    setCorridaFallo(false);
    setFase("listo");
    setTimeout(() => setFase("terminado"), 1000);

    // Cuántos pagos nuevos dejó cada archivo de ESTA corrida. Sale de
    // `archivos_procesados`, que llena el pipeline.
    try {
      const res = await fetch("/api/archivos/procesados");
      const json = await res.json();
      const desde = corridaDesdeRef.current;
      const nuevas: Procesado[] = (json.data ?? []).filter(
        (p: Procesado) => new Date(p.procesado_at).getTime() >= desde
      );
      if (!nuevas.length) {
        setResultadoCorrida("La corrida terminó. No entró ningún archivo nuevo.");
      } else {
        const pagos = nuevas.reduce((s, p) => s + (p.pagos_nuevos ?? 0), 0);
        const fallidos = nuevas.filter((p) => p.resultado === "error").length;
        setResultadoCorrida(
          `Terminó: ${nuevas.length} archivo(s), ${pagos} pago(s) nuevo(s)` +
            (fallidos ? ` · ${fallidos} con error` : "")
        );
      }
    } catch {
      setResultadoCorrida("La corrida terminó.");
    }
  }, [stopPolling, fetchPendientes, fetchProcesados]);

  // 🔴 Una consulta fallida ya NO suelta el botón (igual que «Actualizar cruce», 2/12/2026):
  // antes un tropiezo de red lo dejaba listo para apretar con la corrida en marcha.
  // Tolera tres seguidos, avisa sin soltarlo y sigue preguntando hasta el tope.
  const fallosRef = useRef(0);
  const startPolling = useCallback(() => {
    stopPolling();
    fallosRef.current = 0;
    const inicio = Date.now();
    // El estado se consulta con el endpoint que ya existe: es el mismo carril.
    pollRef.current = setInterval(async () => {
      if (Date.now() - inicio > 15 * 60 * 1000) {
        stopPolling();
        setCorriendo(false);
        enCursoRef.current = false;
        return;
      }
      try {
        const res = await fetch("/api/cruce/trigger/status");
        const json = await res.json();
        if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo consultar el estado");
        if (fallosRef.current >= 3) setError(null);
        fallosRef.current = 0;
        if (json.status !== "running") { enCursoRef.current = false; alTerminar(json); }
      } catch {
        fallosRef.current += 1;
        if (fallosRef.current === 3) setError({
          origen: "conexion", titulo: "Perdimos el seguimiento de la corrida",
          que: "La corrida sí arrancó y puede seguir en marcha. Lo que se cortó fue la conexión para saber cuándo termina.",
          hacer: "No vuelvas a apretar. La pantalla sigue preguntando sola; si en unos minutos no cambia, recarga la página.",
          guardado: true,
        });
      }
    }, 5000);
  }, [stopPolling, alTerminar]);

  /**
   * Re-enganche al montar: si ya hay una corrida en curso —porque la persona
   * apretó y navegó a otra sección— se vuelve a seguir. El estado vive en el
   * servidor, que es un solo carril. Patrón del 2026-07-27 (`096fbdf`).
   */
  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const res = await fetch("/api/cruce/trigger/status");
        const json = await res.json();
        if (vivo && json.status === "running") {
          enCursoRef.current = true;
          corridaDesdeRef.current = Date.now();
          setCorriendo(true);
          startPolling();
        }
      } catch {
        // Sin estado, la pantalla arranca en reposo.
      }
    })();
    return () => { vivo = false; };
    // Solo al montar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleProcesar = async () => {
    // El ref frena el doble clic antes de que se pinte el botón apagado.
    if (enCursoRef.current) return;
    enCursoRef.current = true;
    setResultadoCorrida("");
    setCorridaFallo(false);
    setFase("nada");
    setError(null);
    setCorriendo(true);
    corridaDesdeRef.current = Date.now();
    try {
      const estado = await fetch("/api/cruce/trigger/status").then((r) => r.json());
      if (estado.status !== "running") {
        const res = await fetch("/api/archivos/trigger", { method: "POST" });
        const json = await res.json();
        if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo iniciar el procesamiento");
      }
      startPolling();
    } catch (e) {
      enCursoRef.current = false;
      setCorriendo(false);
      setError(avisoDe(e));
    }
  };

  /* ── El semáforo (§4) ───────────────────────────────────────────────────── */

  /**
   * Le pregunta al pipeline si ese archivo sirve para la caja donde cayó.
   *
   * 🔴 **Un veredicto que no se entiende NO se pinta.** Cualquier sorpresa
   * —error de red, timeout, un estado que esta versión no conoce— cae en el
   * estado neutro "No se pudo revisar", nunca en verde ni en rojo: un semáforo
   * caído tiene que dejar trabajar, y uno que inventa un color deja de servir.
   */
  const pedirVeredicto = useCallback(async (ruta: string, fuente: string): Promise<Revision> => {
    try {
      const res = await fetch("/api/archivos/revisar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ruta, fuente }),
      });
      const json = await res.json();
      if (res.ok && VEREDICTOS_DEL_PIPELINE.includes(json?.estado)) {
        return {
          estado: json.estado as Veredicto,
          filas: typeof json.filas === "number" ? json.filas : null,
          espera: typeof json.espera === "string" ? json.espera : null,
        };
      }
    } catch {
      // Cae en "sin_revisar".
    }
    return { estado: "sin_revisar", filas: null, espera: null };
  }, []);

  /**
   * Deja el archivo en el **apartado de revisión** y pide el veredicto, apenas se
   * suelta y sin que nadie apriete nada.
   *
   * 🔴 **El archivo se sube acá una sola vez en su vida.** El pipeline revisa
   * leyendo el archivo del depósito, así que para revisarlo antes de que entre a
   * la bandeja tiene que estar subido en algún lado — y mandárselo por el cuerpo
   * de una petición de esta app chocaría con el límite de ~4,5 MB de Vercel, o
   * sea que fallaría justo con la cartera. `revision/` es ese "algún lado", y el
   * pipeline **no lo lista nunca**: un archivo ahí no existe para la corrida.
   * Al apretar Subir se **mueve** a `entrada/`; no se vuelve a subir.
   *
   * ⚠️ **El lote de PayU no se decide acá**: se arma sobre la tanda que se sube
   * junta, o sea al apretar Subir.
   */
  const editarPreparado = (id: string, cambios: Partial<Preparado>) =>
    setPreparados((prev) => prev.map((p) => (p.id === id ? { ...p, ...cambios } : p)));

  const soltarEnApartado = async (p: Preparado) => {
    editarPreparado(p.id, {
      revision: { estado: "revisando", filas: null, espera: null },
      error: "",
    });

    try {
      const res = await fetch("/api/archivos/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nombre: p.file.name,
          fuente: p.fuente,
          zona: REVISION,
          id: nuevoIdSoltado(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "No se pudo preparar la revisión");

      const supabase = createClient();
      const { error: errSubida } = await supabase.storage
        .from(BUCKET)
        .uploadToSignedUrl(json.ruta, json.token, p.file);
      if (errSubida) throw new Error(errSubida.message);

      editarPreparado(p.id, { rutaRevision: json.ruta });
      editarPreparado(p.id, { revision: await pedirVeredicto(json.ruta, p.fuente) });
    } catch {
      // ⚠️ Si el archivo no llegó al apartado no se puede revisar, pero **sí se
      // puede subir**: `handleSubir` vuelve al camino de siempre (subida directa
      // a la bandeja) cuando no hay copia en revisión. El área no se queda sin
      // poder trabajar porque el depósito tuvo un hipo.
      editarPreparado(p.id, {
        rutaRevision: null,
        revision: { estado: "sin_revisar", filas: null, espera: null },
      });
    }
  };

  /** Suelta la copia del apartado. Sin esto, cada archivo soltado por error se queda ahí. */
  const borrarDelApartado = (ruta: string | null) => {
    if (!ruta) return;
    void fetch("/api/archivos/revision", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ruta }),
    }).catch(() => null);
  };

  const quitarPreparado = (id: string) => {
    borrarDelApartado(preparados.find((p) => p.id === id)?.rutaRevision ?? null);
    setPreparados((prev) => prev.filter((p) => p.id !== id));
  };

  /* ── Soltar archivos en una caja ────────────────────────────────────────── */

  const agregarArchivos = async (files: FileList | File[], fuente: string) => {
    const lista = Array.from(files);
    if (!lista.length) return;

    setError(null);
    setMensaje("");
    setLeyendo(true);

    try {
      const nuevos: Preparado[] = [];
      for (const file of lista) {
        nuevos.push({
          id: `${fuente}-${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          fuente,
          huella: await huellaDe(file),
          repetido: null,
          confirmadoRepetido: false,
          avisoCuenta: avisoDeCuenta(file.name, fuente),
          confirmadoCuenta: false,
          rutaRevision: null,
          revision: null,
          estado: "pendiente",
          error: "",
        });
      }

      // El aviso de repetido, antes de subir nada.
      try {
        const res = await fetch("/api/archivos/huellas", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ huellas: nuevos.map((n) => n.huella) }),
        });
        const json = await res.json();
        const porHuella = new Map<string, Repetido>(
          (json.conocidas ?? []).map((c: Repetido) => [c.huella, c])
        );
        for (const n of nuevos) n.repetido = porHuella.get(n.huella) ?? null;
      } catch {
        // Sin registro no se puede avisar, pero se puede subir igual: el aviso
        // es una ayuda, no una condición.
      }

      setPreparados((prev) => [...prev, ...nuevos]);

      // La revisión arranca sola, apenas se soltó y sin esperar a nadie. Cada
      // archivo va por su cuenta: con la cartera en la tanda, encadenarlos
      // dejaría a los demás sin veredicto durante segundos.
      for (const n of nuevos) void soltarEnApartado(n);
    } finally {
      setLeyendo(false);
    }
  };

  /* ── Subir ──────────────────────────────────────────────────────────────── */

  /**
   * Listo para subir = sin aviso pendiente de confirmar y **sin veredicto rojo**.
   *
   * 🔴 **Un archivo en rojo no se sube, y eso cambia la regla anterior** ("el
   * rojo avisa, no bloquea"). Cambió la situación, no el criterio: esa regla
   * hablaba de un archivo **que ya estaba en la bandeja**, donde sacarlo con la ✕
   * es el arreglo. Acá todavía no entró, y dejarlo entrar no tiene ninguna
   * ventaja — un archivo que el pipeline no puede abrir ahora tampoco lo va a
   * poder abrir en la corrida.
   *
   * ⚠️ **"No se pudo revisar" NO es rojo y sí se sube**: con el servicio de
   * revisión caído el área tiene que poder seguir trabajando, con el freno del
   * pipeline como red. Lo mismo mientras dice "Revisando…": el veredicto llega
   * antes de que nadie termine de soltar el resto de la tanda.
   */
  const estaListo = (p: Preparado) =>
    p.estado !== "listo" &&
    (!p.repetido || p.confirmadoRepetido) &&
    (!p.avisoCuenta || p.confirmadoCuenta) &&
    !esRojo(p.revision ?? undefined);

  const subibles = preparados.filter(estaListo);
  const conAvisoSinResolver = preparados.filter(
    (p) => p.estado !== "listo" && !estaListo(p) && !esRojo(p.revision ?? undefined)
  ).length;
  const enRojo = preparados.filter((p) => esRojo(p.revision ?? undefined)).length;
  /**
   * Los que todavía no tienen veredicto. **No bloquean Subir** —el §5 solo frena
   * lo rojo—, pero se dicen: apretar Subir un segundo después de soltar movería
   * el archivo antes de que llegue la respuesta, y el veredicto se perdería.
   */
  const revisandose = preparados.filter((p) => p.revision?.estado === "revisando").length;

  /**
   * El par de PayU: los dos archivos se suben con el MISMO prefijo de lote, y
   * eso es lo que reemplaza al emparejamiento **por orden de llegada** del
   * pipeline —un riesgo anotado desde agosto: un par mal armado no falla,
   * produce pagos con el monto de otra tanda.
   */
  const lotesDePayu = (items: Preparado[]): Map<string, string> => {
    const asignados = new Map<string, string>();
    const payu = items.filter((p) => p.fuente === PAYU_PAR[0]);
    const moneda = items.filter((p) => p.fuente === PAYU_PAR[1]);
    for (let i = 0; i < Math.min(payu.length, moneda.length); i++) {
      const lote = nuevoLote();
      asignados.set(payu[i].id, lote);
      asignados.set(moneda[i].id, lote);
    }
    return asignados;
  };

  const payuDesparejado = (() => {
    const payu = subibles.filter((p) => p.fuente === PAYU_PAR[0]).length;
    const moneda = subibles.filter((p) => p.fuente === PAYU_PAR[1]).length;
    if (payu === moneda) return "";
    const falta = payu > moneda ? ETIQUETA_FUENTE[PAYU_PAR[1]] : ETIQUETA_FUENTE[PAYU_PAR[0]];
    return `Falta el archivo de ${falta}: ese par no se procesa hasta que llegue el otro. Se guarda para la próxima.`;
  })();

  const handleSubir = async () => {
    if (!subibles.length) return;
    setSubiendo(true);
    setError(null);
    setMensaje("");

    const lotes = lotesDePayu(subibles);
    const supabase = createClient();
    let ok = 0;

    for (const p of subibles) {
      editarPreparado(p.id, { estado: "subiendo", error: "" });
      try {
        const lote = lotes.get(p.id) ?? null;
        const cuerpo = {
          fuente: p.fuente,
          nombre: p.file.name,
          huella: p.huella,
          lote,
          tamano: p.file.size,
        };

        if (p.rutaRevision) {
          // 🔴 El archivo ya está en el depósito desde que se soltó: acá solo se
          // **mueve** del apartado a la bandeja, con su nombre final y su lote.
          // No se vuelve a subir — el archivo viaja una sola vez desde el
          // navegador, que es lo que esquiva el límite de ~4,5 MB de Vercel.
          const res = await fetch("/api/archivos/revision", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...cuerpo, desde: p.rutaRevision }),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || "No se pudo subir el archivo");

          // El veredicto viaja con el archivo: la tarjeta de la bandeja sigue
          // mostrando lo que se revisó, en vez de volver a gris sin motivo.
          // ⚠️ Solo si YA hay veredicto: si alguien apretó Subir mientras decía
          // "Revisando…", copiar ese estado dejaría la tarjeta de la bandeja
          // revisándose para siempre — la respuesta va a llegar a una ruta que ya
          // no existe.
          const veredicto = p.revision;
          if (veredicto && veredicto.estado !== "revisando") {
            setRevisiones((prev) => ({ ...prev, [json.ruta]: veredicto }));
          }
        } else {
          // ⚠️ Camino de reserva: el archivo nunca llegó al apartado (un fallo
          // del depósito al soltarlo), así que se sube directo a la bandeja como
          // antes de que el semáforo existiera. Sin esto, un hipo al soltar
          // dejaría el archivo sin forma de entrar.

          // 1. La app firma; por acá NO pasa el archivo.
          const res = await fetch("/api/archivos/upload-url", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ nombre: p.file.name, fuente: p.fuente, lote }),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || "No se pudo preparar la subida");

          // 2. El navegador sube DIRECTO al depósito, saltándose el límite de
          //    ~4,5 MB de Vercel. Ver §2 de la spec original.
          const { error: errSubida } = await supabase.storage
            .from(BUCKET)
            .uploadToSignedUrl(json.ruta, json.token, p.file);
          if (errSubida) throw errorDeRespuesta(new Response(null, { status: 503 }), { aviso: {
            origen: "base", titulo: "El depósito de archivos no recibió el archivo",
            que: "No se subió.", hacer: "Vuelve a apretar Subir.", guardado: false,
          } }, "");

          // 3. Se deja constancia de quién subió qué.
          await fetch("/api/archivos/registrar", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...cuerpo, ruta: json.ruta }),
          }).catch(() => null);
        }

        editarPreparado(p.id, { estado: "listo" });
        ok++;
      } catch (e) {
        // El texto técnico del depósito no sirve en la caja: va el aviso en una línea.
        const a = avisoDe(e);
        editarPreparado(p.id, {
          estado: "error",
          error: [a.titulo, a.hacer].filter(Boolean).join(". "),
        });
      }
    }

    setSubiendo(false);
    // Lo que quedó en rojo se queda en su caja con su mensaje, y el mensaje de
    // arriba lo dice: si no, "3 archivo(s) subido(s)" sobre una tanda de 4 se lee
    // como que entraron todos.
    setMensaje(
      ok
        ? `${ok} archivo(s) subido(s). Ya pueden procesarse.` +
            (enRojo ? ` ${enRojo} no se subió: revisá el mensaje en su caja.` : "")
        : ""
    );
    // Los que quedaron bien salen de la caja: ya viven en el depósito.
    setPreparados((prev) => prev.filter((p) => p.estado !== "listo"));
    await fetchPendientes();
  };

  /* ── Quitar del depósito ────────────────────────────────────────────────── */

  const handleQuitar = async (ruta: string) => {
    if (quitando !== null) return;
    setQuitando(ruta);
    setError(null);
    try {
      const res = await fetch("/api/archivos/pendientes", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ruta }),
      });
      const json = await res.json();
      if (!res.ok) throw errorDeRespuesta(res, json, "No se pudo quitar el archivo");
      await fetchPendientes();
    } catch (e) {
      setError(avisoDe(e));
    } finally {
      setQuitando(null);
    }
  };

  /* ── Render ─────────────────────────────────────────────────────────────── */

  const esperandoTotal = pendientes.length;

  /**
   * ¿Hay algún archivo **de cruce** en rojo?
   *
   * Mira los **soltados** (que es donde vive hoy el veredicto) y también los que
   * ya están en la bandeja, por si uno entró antes de que el semáforo existiera o
   * por el camino de reserva.
   *
   * Solo los de cruce: son los que se leen **antes** que los pagos, así que uno
   * ilegible frena la cadena entera y no entra **ningún** pago — es el caso del
   * 21 de septiembre. Un banco en rojo estropea lo suyo y nada más, y para eso
   * ya está su propia tarjeta.
   */
  const esDeCruce = (fuente: string) => FUENTES_CRUCE.some((f) => f.value === fuente);
  const cruceEnRojo =
    preparados.some((p) => esDeCruce(p.fuente) && esRojo(p.revision ?? undefined)) ||
    pendientes.some((a) => esDeCruce(a.fuente) && esRojo(revisiones[a.ruta]));

  /** Las props que toda caja necesita y no dependen de su fuente. */
  const propsCaja = {
    revisiones,
    corriendo,
    quitando,
    onSoltar: agregarArchivos,
    onQuitarPreparado: quitarPreparado,
    onEditarPreparado: editarPreparado,
    onQuitarDeposito: handleQuitar,
  };

  const renderCaja = (f: Fuente, nota?: string) => (
    <Caja
      key={f.value}
      fuente={f}
      nota={nota}
      esperando={pendientes.filter((a) => a.fuente === f.value)}
      enCaja={preparados.filter((p) => p.fuente === f.value)}
      {...propsCaja}
    />
  );

  const SVG = { fill: "none", stroke: "currentColor", strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  const ICO_AVISO = <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>;
  const ICO_PLAY = <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M5 3l14 9-14 9V3z" /></svg>;

  return (
    <div className="rd-cargar">
      <div className="wrap">
        <div className="page">
          <div className="head">
            <div>
              <h1>Cargar archivos</h1>
              <p className="lede">Suelta cada archivo en su caja, súbelo y procesa. <b>Antes de las 9:30.</b></p>
            </div>

            {/* Un solo botón que cambia (ronda 5 · A): Subir mientras haya algo en las
                cajas, Procesar cuando no, ✓ Listo al terminar y después el paso siguiente. */}
            {preparados.length > 0 ? (
              <div className="acciones">
                {esperandoTotal > 0 && (
                  <button className="btn2" type="button" onClick={handleProcesar} disabled={corriendo || subiendo}>
                    {ICO_PLAY}Procesar {esperandoTotal} en espera
                  </button>
                )}
                <button className="cta" type="button" onClick={handleSubir} disabled={subiendo || leyendo || !subibles.length}>
                  {subiendo ? (<><span className="gira" aria-hidden="true" />Subiendo…</>)
                    : leyendo ? (<><span className="gira" aria-hidden="true" />Leyendo…</>)
                    : (<><svg width="18" height="18" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M12 16V4m0 0L8 8m4-4 4 4" /><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>Subir {subibles.length === 1 ? "1 archivo" : `${subibles.length} archivos`}</>)}
                </button>
              </div>
            ) : fase === "terminado" ? (
              <div className="acciones">
                <button className="btn2" type="button" onClick={handleProcesar}>
                  <svg width="16" height="16" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 21v-5h5" /></svg>
                  Volver a procesar
                </button>
                <Link className="cta" href="/">
                  Mirar en el consolidado
                  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth={2} {...SVG}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </Link>
              </div>
            ) : (
              <button
                className="cta"
                type="button"
                onClick={handleProcesar}
                disabled={corriendo || fase === "listo"}
                title={corriendo ? "Espera a que termine la corrida" : "Corre el proceso sobre todo lo que esté en la entrada"}
              >
                {corriendo ? (<><span className="gira" aria-hidden="true" />Procesando…</>)
                  : fase === "listo" ? (<span className="listo"><svg width="18" height="18" viewBox="0 0 24 24" strokeWidth={2.4} {...SVG}><path className="chk" d="M20 6 9 17l-5-5" /></svg>Listo</span>)
                  : (<>{ICO_PLAY}Procesar archivos {esperandoTotal > 0 && <span className="c num">{esperandoTotal}</span>}</>)}
              </button>
            )}
          </div>

          <div className="estado">
            <span className={`pz ${preparados.length ? "on" : ""}`}><i />{preparados.length} en las cajas</span>
            {enRojo > 0 && <span className="pz mal"><i />{enRojo} no se va a subir: mira el mensaje en su caja</span>}
            {conAvisoSinResolver > 0 && <span className="pz ojo"><i />{conAvisoSinResolver} con un aviso sin confirmar</span>}
            {revisandose > 0 && <span className="pz"><i />{revisandose} revisándose…</span>}
            <span className={`pz ${esperandoTotal ? "on" : ""}`}><i />{esperandoTotal} esperando a procesarse</span>
          </div>

          <div className="avisos">
            <AvisoError aviso={error} onCerrar={() => setError(null)} className="" />
            {resultadoCorrida && !corridaFallo && (
              <div className="aviso ok" role="status">
                <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth={2.2} {...SVG}><path d="M20 6 9 17l-5-5" /></svg>
                <span>{resultadoCorrida}</span>
              </div>
            )}
            {mensaje && (
              <div className="aviso ok" role="status">
                <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth={2.2} {...SVG}><path d="M20 6 9 17l-5-5" /></svg>
                <span>{mensaje}</span>
              </div>
            )}
            {cruceEnRojo && (
              <div className="aviso mal">
                {ICO_AVISO}
                <span><b>Hay un archivo del cruce con problemas.</b> Si procesas así, la corrida se va a frenar y no va a entrar ningún pago. Reemplázalo o quítalo de su caja.</span>
              </div>
            )}
            {payuDesparejado && (
              <div className="aviso ojo">{ICO_AVISO}<span><b>PayU va en par.</b> {payuDesparejado}</span></div>
            )}
          </div>

          <section className="grupo">
            <div className="eti2">Archivos del cruce <span>{FUENTES_CRUCE.length}</span></div>
            <div className="cajas">{FUENTES_CRUCE.map((f) => renderCaja(f))}</div>
          </section>

          <section className="grupo">
            <div className="eti2">Ingresos de bancos <span>{FUENTES_BANCOS.length}</span></div>
            <div className="cajas">
              {/* Las dos de PayU van juntas: ahí nace el lote. */}
              {FUENTES_BANCOS.map((f) => renderCaja(f, PAYU_PAR.includes(f.value) ? "Va en par: uno solo no se procesa." : undefined))}
            </div>
          </section>

          <section className="grupo">
            <div className="tcab">
              <div className="eti2">Últimos archivos procesados <span>{totalProcesados.toLocaleString("es-CO")}</span></div>
              <label className="solo">
                <input type="checkbox" checked={soloErrores} onChange={(e) => setSoloErrores(e.target.checked)} />
                Solo los que fallaron
              </label>
            </div>
            <div className="tabla">
              <div className="tr th">
                <span>Archivo</span><span>Fuente</span><span>Procesado</span><span className="r">Filas</span><span className="r">Pagos nuevos</span><span>Resultado</span><span>Detalle</span>
              </div>
              <div className="cuerpo">
                {procesados.map((p) => {
                  const mal = p.resultado === "error";
                  return (
                    <div key={p.id} className="tr">
                      <span className="mono trunc" title={p.nombre}>{p.nombre}</span>
                      <span>{ETIQUETA_FUENTE[p.fuente] ?? p.fuente}</span>
                      <span className="num">{fmtFecha(p.procesado_at)}</span>
                      <span className="r num">{p.filas_leidas?.toLocaleString("es-CO") ?? "—"}</span>
                      <span className="r num">{p.pagos_nuevos?.toLocaleString("es-CO") ?? "—"}</span>
                      <span className={`st ${mal ? "mal" : ""}`}><i />{mal ? "Error" : "OK"}</span>
                      <span className={`det ${mal ? "mal" : ""}`}>{p.detalle ?? "—"}</span>
                    </div>
                  );
                })}
                {procesados.length === 0 && (
                  <p className="vaciot">{soloErrores ? "Ningún archivo falló." : "Todavía no se ha procesado ningún archivo."}</p>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
