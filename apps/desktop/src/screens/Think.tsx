import { useEffect, useRef, useState } from "react";
import { clockTime, dayLabel } from "../lib/format";
import { useApp } from "../state/store";

export function Think() {
  const app = useApp();
  const { thoughts, thinkPrefill } = app;
  const [text, setText] = useState("");
  const [keptMsg, setKeptMsg] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const keptTimer = useRef<number | null>(null);

  useEffect(() => {
    if (thinkPrefill !== null) {
      setText(thinkPrefill);
      app.clearThinkPrefill();
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thinkPrefill]);

  useEffect(() => () => {
    if (keptTimer.current) window.clearTimeout(keptTimer.current);
  }, []);

  const keep = async () => {
    const value = text.trim();
    if (!value) {
      textareaRef.current?.focus();
      return;
    }
    const thought = await app.keepThought(value);
    if (!thought) return;
    setText("");
    setKeptMsg(`Kept · ${clockTime(thought.at)}`);
    if (keptTimer.current) window.clearTimeout(keptTimer.current);
    keptTimer.current = window.setTimeout(() => setKeptMsg(""), 3200);
  };

  return (
    <div className="think">
      <div className="think-eyebrow">
        <i />
        THINK
      </div>
      <h1>Think</h1>
      <p className="think-sub">Kept in Think. None of it has to become a note.</p>

      <div className="refuge">
        <textarea
          ref={textareaRef}
          placeholder="I don't know what I'm thinking yet."
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void keep();
            }
          }}
        />
        <div className="refuge-foot">
          <span className="hint-line">No title. No state. Invisible to the graph and to every count.</span>
          <div className="thinkbar-actions">
            <span className={`kept-msg ${keptMsg ? "show" : ""}`}>{keptMsg}</span>
            <button className="pill-ink" onClick={() => void keep()}>
              Keep it
            </button>
            <span className="keys">
              <kbd>Ctrl</kbd>
              <kbd>↵</kbd>
            </span>
          </div>
        </div>
      </div>

      {thoughts.length === 0 ? (
        <div className="stream-empty">Nothing here yet. Write the half-formed thing.</div>
      ) : (
        <div className="stream">
          {thoughts.map((t) => (
            <div className="thought" key={t.id}>
              <span className="tdot" />
              <div>
                <p>{t.text}</p>
                <div className="tmeta">
                  <span>
                    {dayLabel(t.at)} · {clockTime(t.at)}
                  </span>
                </div>
              </div>
              <div className="tacts">
                <button onClick={() => void app.crystallizeThought(t.id)} title="Turn this thought into a note">
                  Crystallize →
                </button>
                <button
                  className="danger"
                  onClick={() => {
                    void app.deleteThought(t.id);
                    app.toast("Thought thrown away");
                  }}
                  title="Throw this thought away"
                >
                  Throw away
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
