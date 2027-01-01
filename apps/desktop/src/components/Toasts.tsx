import { memo } from "react";
import { Toast } from "../ui";
import { useApp } from "../state/store";

function ToastsImpl() {
  const { toasts, dismissToast } = useApp();
  const latest = toasts[toasts.length - 1];
  return (
    <Toast
      show={!!latest}
      text={latest?.text ?? ""}
      kind={latest?.kind ?? "info"}
      actionLabel={latest?.action?.label}
      onAction={() => {
        latest?.action?.run();
        if (latest) dismissToast(latest.id);
      }}
      onDismiss={() => latest && dismissToast(latest.id)}
    />
  );
}

export const Toasts = memo(ToastsImpl);
