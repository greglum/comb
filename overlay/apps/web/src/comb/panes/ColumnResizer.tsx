/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { useResizeDrag, type ResizeBounds } from "../../hooks/useResizeDrag";

const KEY_STEP = 16;

/** The hairline after a column, which drags its width. */
export function ColumnResizer({
  label,
  width,
  bounds,
  onLive,
  onCommit,
  onReset,
}: {
  label: string;
  width: number;
  bounds: ResizeBounds;
  /** The width under the pointer; null once the drag is over. */
  onLive: (width: number | null) => void;
  onCommit: (width: number) => void;
  onReset: () => void;
}) {
  const drag = useResizeDrag<HTMLDivElement>(() => ({
    width,
    edge: "right",
    bounds,
    resize: (next) => {
      const rounded = Math.round(next);
      onLive(rounded);
      return rounded;
    },
    finish: (next, moved) => {
      if (moved) onCommit(next);
    },
    cleanup: () => onLive(null),
  }));
  return (
    <div className="relative w-px shrink-0 bg-border/60">
      <div
        role="separator"
        tabIndex={0}
        aria-label={`Resize ${label}`}
        aria-orientation="vertical"
        aria-valuenow={width}
        aria-valuemin={bounds.min}
        aria-valuemax={bounds.max}
        className="group absolute inset-y-0 left-1/2 z-10 w-1.5 -translate-x-1/2 cursor-col-resize touch-none outline-none select-none"
        ref={drag.ref}
        onPointerDown={drag.onPointerDown}
        onPointerMove={drag.onPointerMove}
        onPointerUp={drag.onPointerUp}
        onPointerCancel={drag.onPointerCancel}
        onLostPointerCapture={drag.onLostPointerCapture}
        onDoubleClick={onReset}
        onKeyDown={(event) => {
          const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
          if (step === 0 || event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          onCommit(Math.max(bounds.min, Math.min(bounds.max, width + step * KEY_STEP)));
        }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors duration-150 group-hover:bg-border group-focus-visible:w-0.5 group-focus-visible:bg-ring group-active:bg-primary/60"
        />
      </div>
    </div>
  );
}
