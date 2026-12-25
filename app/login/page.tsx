"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next") || "/";
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="login-card"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const res = await fetch("/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        if (res.ok) {
          // Only allow same-site redirects.
          router.replace(next.startsWith("/") && !next.startsWith("//") ? next : "/");
          router.refresh();
        } else {
          setError((await res.json()).error ?? "Sign-in failed");
          setBusy(false);
        }
      }}
    >
      <div className="brand">
        <span className="brand-mark">W</span> Wiki
      </div>
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" autoFocus />
      <button className="btn-primary" disabled={busy || !password}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
      {error && <p className="alert">{error}</p>}
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="login">
      <Suspense>
        <LoginForm />
      </Suspense>
    </div>
  );
}
