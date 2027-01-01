// Aswattha UI primitives — the one implementation of each control.
// Every rebuilt screen and the shell consume these; no screen-local copies.

import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../lib/icons";
import { Dither, type DitherDensity } from "../components/Undertone";

export { Prose, InlineProse } from "./Prose";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

// ── Tooltip ─────────────────────────────────────────────────────────────────
// Timing follows Linear's rule: first tooltip 1000ms, 0ms while moving through
// the same group, 120ms for high-frequency icon buttons.

let tipLast = { group: "", at: 0 };

export function Tooltip({
  text,
  children,
  delay,
  group,
  className,
}: {
  text: string;
  children: ReactNode;
  delay?: number;
  group?: string;
  className?: string;
}) {
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const timer = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  const clear = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  const show = () => {
    const now = performance.now();
    let wait = delay ?? 1000;
    if (group && tipLast.group === group && now - tipLast.at < 700) wait = 0;
    clear();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      const rect = wrapRef.current?.getBoundingClientRect();
      if (!rect) return;
      const x = Math.max(72, Math.min(window.innerWidth - 72, rect.left + rect.width / 2));
      setPos({ left: x, top: rect.bottom + 8 });
      setOpen(true);
      tipLast = { group: group ?? "", at: performance.now() };
    }, wait);
  };
  const hide = () => {
    clear();
    setOpen(false);
  };
  useEffect(() => clear, []);
  return (
    <span
      ref={wrapRef}
      className={cx("ui-tip-wrap", className)}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocusCapture={show}
      onBlurCapture={hide}
    >
      {children}
      {open &&
        createPortal(
          <span className="ui-tip" role="tooltip" style={{ left: pos.left, top: pos.top }}>
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}

// ── Button ──────────────────────────────────────────────────────────────────

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  icon?: IconName;
  iconRight?: IconName;
}

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  iconRight,
  children,
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  const iconSize = 16;
  return (
    <button type={type} className={cx("ui-btn", `ui-btn-${variant}`, `ui-btn-${size}`, className)} {...rest}>
      {icon && <Icon name={icon} size={iconSize} />}
      {children !== undefined && children !== null && <span className="ui-btn-label">{children}</span>}
      {iconRight && <Icon name={iconRight} size={12} />}
    </button>
  );
}

// ── IconButton ──────────────────────────────────────────────────────────────

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  icon: IconName;
  label: string;
  size?: "sm" | "md";
  tooltip?: string | false;
  group?: string;
  delay?: number;
}

export function IconButton({
  icon,
  label,
  size = "md",
  tooltip,
  group,
  delay,
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      type={type}
      className={cx("ui-icon-btn", size === "sm" && "ui-icon-btn-sm", className)}
      aria-label={label}
      {...rest}
    >
      <Icon name={icon} size={size === "sm" ? 12 : 16} />
    </button>
  );
  if (tooltip === false) return button;
  return (
    <Tooltip text={tooltip ?? label} delay={delay ?? 120} group={group}>
      {button}
    </Tooltip>
  );
}

// ── Seg ─────────────────────────────────────────────────────────────────────

export interface SegOption<T extends string = string> {
  value: T;
  label: string;
  icon?: IconName;
  count?: number;
  testId?: string;
}

export function Seg<T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div className={cx("ui-seg", className)} role="tablist" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          className={cx("ui-seg-item", value === o.value && "on")}
          data-testid={o.testId}
          onClick={() => onChange(o.value)}
        >
          {o.icon && <Icon name={o.icon} size={16} />}
          <span>{o.label}</span>
          {o.count !== undefined && o.count > 0 && <span className="ui-seg-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

// ── Chip / Tag / StateChip ──────────────────────────────────────────────────

export type ChipHue = "accent" | "rose" | "violet" | "sky" | "green" | "amber" | "teal" | "dim";

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  count?: ReactNode;
  dot?: string;
  hue?: ChipHue;
  glyph?: ReactNode;
  inferred?: boolean;
  as?: "button" | "span";
  ref?: Ref<HTMLButtonElement>;
}

// One chip shell for every chip in the app: a neutral surface with the hue and
// glyph in the slot. A chip is a button unless it only shows state.
export function Chip({
  active,
  count,
  dot,
  hue,
  glyph,
  inferred,
  as = "button",
  children,
  className,
  type = "button",
  ...rest
}: ChipProps) {
  const cls = cx("ui-chip", active && "on", inferred && "inferred", as === "span" && "ui-chip-static", className);
  const inner = (
    <>
      {glyph !== undefined && glyph !== null ? (
        <span className="ui-chip-glyph" aria-hidden="true">
          {glyph}
        </span>
      ) : (
        dot && <i className="ui-dot" style={{ background: dot }} aria-hidden="true" />
      )}
      {children !== undefined && children !== null && children !== false && <span className="ui-chip-label">{children}</span>}
      {count !== undefined && count !== null && <b>{count}</b>}
    </>
  );
  if (as === "span") {
    return (
      <span className={cls} data-hue={hue} {...(rest as HTMLAttributes<HTMLSpanElement>)}>
        {inner}
      </span>
    );
  }
  return (
    <button type={type} className={cls} aria-pressed={active} data-hue={hue} {...rest}>
      {inner}
    </button>
  );
}

export function Tag({
  auto,
  onClick,
  children,
  className,
  title,
}: {
  auto?: boolean;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const cls = cx("ui-tag", auto && "ui-tag-auto", className);
  const inner = <span className="ui-tag-label">{children}</span>;
  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick} title={title}>
        {inner}
      </button>
    );
  }
  return (
    <span className={cls} title={title}>
      {inner}
    </span>
  );
}

export type StateHue = "amber" | "sky" | "violet" | "green" | "rose" | "accent" | "dim";

export function StateChip({
  hue = "dim",
  auto,
  children,
  onClick,
  title,
  className,
  testId,
}: {
  hue?: StateHue;
  auto?: boolean;
  children: ReactNode;
  onClick?: () => void;
  title?: string;
  className?: string;
  testId?: string;
}) {
  const inner = (
    <>
      <i aria-hidden="true" />
      <span>{children}</span>
      {auto && <span className="ui-auto">auto</span>}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={cx("ui-state-chip", "ui-state-chip-btn", className)}
        data-s={hue}
        onClick={onClick}
        title={title}
        data-testid={testId}
      >
        {inner}
      </button>
    );
  }
  return (
    <span className={cx("ui-state-chip", className)} data-s={hue} title={title} data-testid={testId}>
      {inner}
    </span>
  );
}

// ── Card / Panel ────────────────────────────────────────────────────────────

export function Card({
  as = "div",
  interactive,
  className,
  children,
  ...rest
}: {
  as?: "div" | "button" | "article";
  interactive?: boolean;
  className?: string;
  children: ReactNode;
} & HTMLAttributes<HTMLElement> &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  const cls = cx("ui-card", interactive && "ui-card-interactive", className);
  if (as === "button") return <button type="button" className={cls} {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)}>{children}</button>;
  if (as === "article") return <article className={cls} {...rest}>{children}</article>;
  return <div className={cls} {...rest}>{children}</div>;
}

export function Panel({
  children,
  className,
  head,
  ...rest
}: { children: ReactNode; className?: string; head?: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <section className={cx("ui-panel", className)} {...rest}>
      {head}
      {children}
    </section>
  );
}

// ── PageHead / SectionHead ──────────────────────────────────────────────────

export function PageHead({
  eyebrow,
  title,
  sub,
  actions,
  className,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cx("ui-page-head", className)}>
      <div className="ui-page-head-main">
        {eyebrow && <div className="ui-eyebrow">{eyebrow}</div>}
        <h1 className="ui-page-title">{title}</h1>
        {sub && <p className="ui-page-sub">{sub}</p>}
      </div>
      {actions && <div className="ui-page-actions">{actions}</div>}
    </header>
  );
}

export function SectionHead({
  title,
  count,
  action,
  className,
  id,
}: {
  title: ReactNode;
  count?: ReactNode;
  action?: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <div className={cx("ui-section-head", className)}>
      <h2 className="ui-section-title" id={id}>{title}</h2>
      {(count !== undefined && count !== null) || action ? (
        <div className="ui-section-right">
          {count !== undefined && count !== null && <span className="ui-section-count">{count}</span>}
          {action}
        </div>
      ) : null}
    </div>
  );
}

// ── Modal ───────────────────────────────────────────────────────────────────

export function Modal({
  open,
  onClose,
  eyebrow,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  eyebrow?: ReactNode;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    prevFocus.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.offsetParent !== null);
    const target = panel?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables()[0] ?? panel;
    target?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const list = focusables();
      if (!list.length) {
        e.preventDefault();
        return;
      }
      const idx = list.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey) {
        if (idx <= 0) {
          e.preventDefault();
          list[list.length - 1].focus();
        }
      } else if (idx === list.length - 1) {
        e.preventDefault();
        list[0].focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      prevFocus.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="ui-modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={cx("ui-modal", wide && "ui-modal-wide")}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        tabIndex={-1}
      >
        <div className="ui-modal-head">
          <div className="ui-modal-head-text">
            {eyebrow && <div className="ui-eyebrow">{eyebrow}</div>}
            <h2 className="ui-modal-title">{title}</h2>
          </div>
          <IconButton icon="close" label="Close" size="sm" onClick={onClose} tooltip={false} />
        </div>
        <div className="ui-modal-body">{children}</div>
        {footer && <div className="ui-modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ── Field / Input ───────────────────────────────────────────────────────────

export function Field({
  label,
  htmlFor,
  hint,
  error,
  className,
  children,
}: {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx("ui-field", className)}>
      {label && (
        <label className="ui-field-label" htmlFor={htmlFor}>
          {label}
        </label>
      )}
      {children}
      {hint && !error && <div className="ui-field-hint">{hint}</div>}
      {error && (
        <div className="ui-field-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx("ui-input", className)} {...rest} />;
}

// ── EmptyState / Skeleton / ErrorState ──────────────────────────────────────

export function EmptyState({
  icon,
  title,
  line,
  action,
  figure,
  footer,
  texture,
  className,
}: {
  icon?: IconName;
  title: ReactNode;
  line?: ReactNode;
  action?: ReactNode;
  /** A hairline sketch that stands in for the icon tile. */
  figure?: ReactNode;
  /** A closing stat row under the action. */
  footer?: ReactNode;
  /** Paper tooth behind the panel (W70) — absent behind prose surfaces. */
  texture?: DitherDensity;
  className?: string;
}) {
  return (
    <div className={cx("ui-empty", texture && "tex-host", className)}>
      {texture && <Dither density={texture} />}
      {figure ? (
        <div className="ui-empty-figure">{figure}</div>
      ) : (
        icon && (
          <span className="ui-empty-icon">
            <Icon name={icon} size={20} />
          </span>
        )
      )}
      <div className="ui-empty-title">{title}</div>
      {line && <p className="ui-empty-line">{line}</p>}
      {action && <div className="ui-empty-action">{action}</div>}
      {footer && <div className="ui-empty-footer">{footer}</div>}
    </div>
  );
}

export function Skeleton({
  w,
  h = 12,
  r = "sm",
  className,
}: {
  w?: number | string;
  h?: number;
  r?: "sm" | "md" | "lg" | "pill";
  className?: string;
}) {
  const radius = r === "pill" ? "var(--r-pill)" : r === "lg" ? "var(--sq-lg)" : r === "md" ? "var(--sq-md)" : "var(--sq-sm)";
  return (
    <span
      className={cx("ui-sk", className)}
      aria-hidden="true"
      style={{ width: w ?? "100%", height: h, borderRadius: radius }}
    />
  );
}

export function ErrorState({
  title,
  body,
  actions,
  className,
}: {
  title: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("ui-error", className)} role="alert">
      <div className="ui-error-title">{title}</div>
      {body && <p className="ui-error-body">{body}</p>}
      {actions && <div className="ui-error-actions">{actions}</div>}
    </div>
  );
}

// ── Toast (presentational; the global manager in components/Toasts.tsx) ────

export function Toast({
  show,
  text,
  kind = "info",
  actionLabel,
  onAction,
  onDismiss,
}: {
  show?: boolean;
  text: string;
  kind?: "info" | "ok" | "error" | "violet";
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div
      className={cx("ui-toast", show && "show")}
      data-kind={kind}
      role="status"
      aria-live="polite"
      onClick={onDismiss}
    >
      <i aria-hidden="true" />
      <span>{text}</span>
      {actionLabel && (
        <button
          type="button"
          className="ui-toast-act"
          onClick={(e) => {
            e.stopPropagation();
            onAction?.();
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
