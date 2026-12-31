// One sentence block's editing surface: a CodeMirror 6 view running the same
// live preview as the Source view (hidden markers away from the caret, live
// styles, undoable mark transactions). ThoughtEditor owns the extensions and
// all handlers; this component only mounts/destroys the view and keeps each
// block's EditorState (and therefore its undo history) across focus changes.

import { useLayoutEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, placeholder as cmPlaceholder } from "@codemirror/view";

export interface BlockEditorProps {
  /** Identity of this editing session: block id (cached) or draft key. */
  sessionKey: string;
  initialText: string;
  initialSelStart: number;
  initialSelEnd?: number;
  extensions: Extension;
  placeholder?: string;
  className?: string;
  ariaLabel: string;
  dataEditBlock?: string;
  dataDraftInput?: boolean;
  stateCache: Map<string, EditorState>;
  cacheable?: boolean;
  onView: (view: EditorView | null) => void;
}

export function BlockEditor({
  sessionKey,
  initialText,
  initialSelStart,
  initialSelEnd,
  extensions,
  placeholder,
  className,
  ariaLabel,
  dataEditBlock,
  dataDraftInput,
  stateCache,
  cacheable = true,
  onView,
}: BlockEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const initialRef = useRef({
    text: initialText,
    selStart: initialSelStart,
    selEnd: initialSelEnd ?? initialSelStart,
    extensions,
    placeholder,
  });
  const onViewRef = useRef(onView);
  onViewRef.current = onView;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const init = initialRef.current;
    const cached = cacheable ? stateCache.get(sessionKey) : undefined;
    let state: EditorState;
    if (cached && cached.doc.toString() === init.text) {
      state = cached;
    } else {
      const exts: Extension[] = [init.extensions];
      if (init.placeholder) exts.push(cmPlaceholder(init.placeholder));
      state = EditorState.create({ doc: init.text, extensions: exts });
    }
    const view = new EditorView({ state, parent: host });
    const len = view.state.doc.length;
    const from = Math.max(0, Math.min(init.selStart, len));
    const to = Math.max(from, Math.min(init.selEnd, len));
    if (view.state.selection.main.from !== from || view.state.selection.main.to !== to) {
      view.dispatch({ selection: { anchor: from, head: to } });
    }
    onViewRef.current(view);
    view.focus();
    return () => {
      if (cacheable) {
        stateCache.set(sessionKey, view.state);
        if (stateCache.size > 80) {
          const first = stateCache.keys().next().value;
          if (first !== undefined && first !== sessionKey) stateCache.delete(first);
        }
      }
      onViewRef.current(null);
      view.destroy();
    };
    // One view per editing session; props are read once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  return (
    <div
      ref={hostRef}
      className={`ts-cm ${className ?? ""}`}
      data-edit-block={dataEditBlock}
      data-draft-input={dataDraftInput ? "" : undefined}
      aria-label={ariaLabel}
    />
  );
}
