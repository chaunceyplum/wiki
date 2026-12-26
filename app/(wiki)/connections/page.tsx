import { headers } from "next/headers";
import { DisconnectButton } from "@/components/Actions";
import { formatDate, timeAgo } from "@/lib/format";
import { baseUrl, resourceUrl } from "@/lib/oauth";
import { getOAuth } from "@/lib/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connected apps" };

export default async function ConnectionsPage() {
  const grants = await getOAuth().list();
  const url = resourceUrl(baseUrl({ headers: await headers() }));
  return (
    <article className="page">
      <h1>Connected apps</h1>
      <p>
        To use this wiki from Claude, add a custom connector with this address: <code>{url}</code>
      </p>
      {grants.length === 0 ? (
        <p className="muted">Nothing is connected.</p>
      ) : (
        <ul className="results">
          {grants.map((g) => (
            <li key={g.id} className="artifact-row">
              <div>
                <strong>{g.client_name}</strong>
                <div className="snippet">
                  Connected {formatDate(g.created_at)} · {g.last_used_at ? `last used ${timeAgo(g.last_used_at)}` : "not used yet"}
                </div>
              </div>
              <DisconnectButton id={g.id} />
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
