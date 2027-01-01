import "../styles/concepts.css";
import { useApp } from "../state/store";
import { conceptCss } from "../lib/concepts";

/** Which concept branch a note belongs to, and a way into it. */
export function ConceptLine({ noteId }: { noteId: string }) {
  const app = useApp();
  const concept = app.concepts.find((c) => c.members.includes(noteId));
  if (!concept) return null;
  return (
    <button
      className="concept-line"
      data-testid="concept-line"
      data-concept-id={concept.id}
      title={`This note stands on the ${concept.name} branch — open it`}
      onClick={() => app.openConcept(concept.id, concept.name)}
    >
      <i style={{ ["--c" as string]: conceptCss(concept.color) }} />
      <span>Branch</span>
      <b>{concept.name}</b>
      <em>{concept.members.length} notes</em>
    </button>
  );
}
