import { memo } from "react";
import { useApp } from "../state/store";

function ToastsImpl() {
  const { toasts, dismissToast } = useApp();
  const latest = toasts[toasts.length - 1];
  return (
    <div
      className={`toast ${latest ? "show" : ""}`}
      data-kind={latest?.kind ?? "info"}
      role="status"
      aria-live="polite"
      onClick={() => latest && dismissToast(latest.id)}
    >
      <i />
      <span>{latest?.text ?? ""}</span>
      {latest?.action && (
        <button
          className="toast-act"
          onClick={(e) => {
            e.stopPropagation();
            latest.action?.run();
            dismissToast(latest.id);
          }}
        >
          {latest.action.label}
        </button>
      )}
    </div>
  );
}

export const Toasts = memo(ToastsImpl);
