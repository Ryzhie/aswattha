import { useApp } from "../state/store";

export function Toasts() {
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
    </div>
  );
}
