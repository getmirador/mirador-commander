import { useEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "./icons.tsx";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ModalProps {
  size?: "sm" | "md" | "wide";
  className?: string;
  bodyClassName?: string;
  ariaLabel: string;
  badge?: string;
  badgeDanger?: boolean;
  title: ReactNode;
  titleTooltip?: string;
  meta?: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  zIndex?: number;
  onRequestClose(): void;
  children: ReactNode;
}

export function Modal({
  size = "sm",
  className = "",
  bodyClassName = "",
  ariaLabel,
  badge,
  badgeDanger,
  title,
  titleTooltip,
  meta,
  headerActions,
  footer,
  zIndex,
  onRequestClose,
  children,
}: ModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onRequestClose);
  closeRef.current = onRequestClose;

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const onKeyDown = (e: KeyboardEvent) => {
      // Only handle keys if this modal is the topmost modal in the DOM.
      const allModals = document.querySelectorAll(".modal-backdrop");
      const topBackdrop = allModals[allModals.length - 1];
      if (topBackdrop && modalRef.current && !topBackdrop.contains(modalRef.current)) return;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
        return;
      }

      if (e.key === "Tab" && modalRef.current) {
        const focusables = [...modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
          (el) => el.offsetParent !== null,
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !modalRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !modalRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      // Restore focus back to the previous element or commander shell so keyboard shortcuts keep working.
      if (previouslyFocused && document.contains(previouslyFocused) && previouslyFocused !== document.body) {
        previouslyFocused.focus({ preventScroll: true });
      } else {
        document.querySelector<HTMLElement>(".commander-shell")?.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      style={zIndex ? { zIndex } : undefined}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onRequestClose();
      }}
    >
      <div ref={modalRef} className={`modal modal-${size} ${className}`.trim()} role="dialog" aria-modal="true" aria-label={ariaLabel}>
        <div className="modal-header">
          <div className="modal-title-group">
            {badge && <span className={`modal-badge ${badgeDanger ? "danger" : ""}`}>{badge}</span>}
            <h2 className="modal-title" title={titleTooltip}>
              {title}
            </h2>
            {meta && <span className="modal-meta">{meta}</span>}
          </div>
          <div className="modal-header-actions">
            {headerActions}
            <button type="button" className="icon-btn" aria-label="Close" onClick={onRequestClose}>
              <CloseIcon />
            </button>
          </div>
        </div>
        <div className={`modal-body ${bodyClassName}`.trim()}>{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}
