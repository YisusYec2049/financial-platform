"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";
import "@/styles/rediseno/login.css";

/**
 * Login del rediseño (lienzo, tablero «1 · Entrar»). La caja se enciende con una
 * línea azul arriba cuando se escribe en ella; los campos entran escalonados.
 */
export default function LoginPage() {
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [ver, setVer]           = useState(false);
  const [error, setError]       = useState("");
  const [loading, setLoading]   = useState(false);
  const router = useRouter();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    const supabase = createClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      setError("Correo o contraseña incorrectos.");
      setLoading(false);
      return;
    }

    router.push("/");
    router.refresh();
  };

  const etiqueta = ver ? "Ocultar la contraseña" : "Ver la contraseña";

  return (
    <div className="rd-login">
      <form className="caja" onSubmit={handleLogin}>
        <div className="marca">
          <i>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2v20" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg>
          </i>
          <h1>Plataforma Financiera</h1>
          <p>Dirección Financiera · acceso del área</p>
        </div>
        <div className="campos">
          <div className="field">
            <label htmlFor="c">Correo</label>
            <input id="c" className="inp" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="tu@udecataluna.edu.co" />
          </div>
          <div className="field">
            <label htmlFor="k">Contraseña</label>
            <div className="inp-w">
              <input id="k" className="inp" type={ver ? "text" : "password"} required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
              <button className="ver" type="button" onClick={() => setVer((v) => !v)} aria-pressed={ver} aria-label={etiqueta} title={etiqueta}>
                {ver ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" /><path d="M9.9 5.2A9.6 9.6 0 0 1 12 5c4.4 0 8 3.5 9.5 7a12 12 0 0 1-3.3 4.4" /><path d="M6.3 6.3A12 12 0 0 0 2.5 12c1.5 3.5 5.1 7 9.5 7a9.6 9.6 0 0 0 4.2-1" /></svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12C4 8.5 7.6 5 12 5s8 3.5 9.5 7c-1.5 3.5-5.1 7-9.5 7s-8-3.5-9.5-7z" /><circle cx="12" cy="12" r="2.5" /></svg>
                )}
              </button>
            </div>
          </div>
          {error && <p className="err" role="alert">{error}</p>}
          <button className="btn" type="submit" disabled={loading}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="m10 17 5-5-5-5" /><path d="M15 12H3" /></svg>
            {loading ? "Entrando…" : "Entrar"}
          </button>
        </div>
        <p className="pie">Las cuentas las crea un administrador del área.<br />Si no puedes entrar, pídesela a quien la administra.</p>
      </form>
    </div>
  );
}
