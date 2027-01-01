import { useEffect, useRef, useState } from "react";

/** Press-and-hold button: completes after 600 ms of holding. Used for every
 * restore in History so a stray click never rewrites a note. */
export function HoldButton({
  label,
  holdingLabel,
  onComplete,
  className,
  title,
}: {
  label: string;
  holdingLabel?: string;
  onComplete: () => void | Promise<void>;
  className?: string;
  title?: string;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);
  const start = () => {
    if (holding) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHolding(false);
      void onComplete();
    }, 600);
  };
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className={`ui-btn ui-btn-primary hold-btn ${holding ? "holding" : ""} ${className ?? ""}`}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      title={title ?? "Hold for 600 ms"}
    >
      <span className="hold-fill" />
      <span className="hold-labels">
        <span className={`hold-label ${holding ? "ghost" : ""}`}>{label}</span>
        <span className={`hold-label ${holding ? "" : "ghost"}`}>{holdingLabel ?? label}</span>
      </span>
    </button>
  );
}
