import Link from "next/link";

export default function NotFound() {
  return (
    <div className="login">
      <div className="login-card" style={{ textAlign: "center" }}>
        <h1 style={{ margin: 0 }}>Not found</h1>
        <p className="muted">That page or revision doesn&apos;t exist.</p>
        <Link className="btn-primary" href="/">
          Go home
        </Link>
      </div>
    </div>
  );
}
