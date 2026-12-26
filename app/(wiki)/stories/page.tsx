import Link from "next/link";
import { getNotes } from "@/lib/server";
import { DraftPostButton } from "@/components/ArtifactPanel";
import { DismissIdeasButton } from "@/components/Actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Story ideas" };

const LABEL = { none: "", idea: "Idea", drafted: "Drafted", published: "Published" };

export default async function StoriesPage() {
  const notes = getNotes();
  const [stories, todo] = await Promise.all([notes.stories(), notes.unsummarized(500)]);
  return (
    <article className="page">
      <h1>Story ideas</h1>
      <p className="muted">
        {todo.length > 0
          ? `${todo.length} page${todo.length === 1 ? " needs" : "s need"} a summary. Ask Claude: “Go through my wiki pages that need a summary and add story ideas.”`
          : "Every page has a summary. To write a post, ask Claude to draft one of these."}
      </p>
      <ul className="results">
        {stories.map((s) => (
          <li key={s.slug} className="artifact-row">
            <div>
              <Link className="result-title" href={`/wiki/${s.slug}`}>
                {s.title}
              </Link>{" "}
              <span className={`status ${s.status}`}>{LABEL[s.status]}</span>
              {s.summary && <p className="snippet">{s.summary}</p>}
              {s.angles.length > 0 && (
                <ul className="angles">
                  {s.angles.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              )}
            </div>
            {s.status === "idea" && (
              <div className="page-actions">
                <DismissIdeasButton slug={s.slug} />
                <DraftPostButton slug={s.slug} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </article>
  );
}
