/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { SquarePenIcon } from "lucide-react";
import {
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefCallback,
} from "react";

import { ComposerSurface } from "../../components/chat/ComposerSurface";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { ComposerGhost } from "./ComposerGhost";
import { resolveComposerKeyAction } from "./composerKeys";
import { ComposerSendButtons, type NewThreadNotice, NewThreadNotices } from "./composerParts";
import {
  NewThreadControls,
  type NewThreadControlsProps,
  NewThreadHeader,
} from "./NewThreadControls";
import {
  type ComposerSuggestions,
  GhostDismissButton,
  isOnlyGhost,
  SuggestionStrip,
  useComposerGhost,
} from "./SuggestionStrip";

export interface CombComposerNewThread extends NewThreadControlsProps, NewThreadNotice {
  readonly setText: (text: string) => void;
  readonly onLaunchForeground: () => void;
  readonly onLaunchBackground: () => void;
  readonly onOpenFullDraft: () => void;
}

export interface CombComposerProps {
  /** Folds to one row while idle, as over the fleet map. */
  readonly compact?: boolean;
  readonly composerRef: RefCallback<HTMLTextAreaElement>;
  readonly newThread: CombComposerNewThread;
  readonly suggestions: ComposerSuggestions;
  /** Escape with nothing left to close. Without it the box only loses the focus. */
  readonly onEscapeToPane?: () => void;
}

const POPUPS =
  '[data-slot="menu-popup"], [data-slot="combobox-popup"], [data-slot="popover-popup"]';

/** Starts a thread from the Comb home, docked at the bottom. */
export function CombComposer({
  compact = false,
  composerRef,
  newThread,
  suggestions,
  onEscapeToPane,
}: CombComposerProps) {
  const { items, onInteractChange } = suggestions;
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const [engaged, setEngaged] = useState(false);

  const { text, busy } = newThread;
  const canSend = text.trim().length > 0 && !busy && newThread.resolution.status === "ready";
  const needsNotice = newThread.replaced || newThread.uncertainThreadKey !== null;
  const folded = compact && !engaged && text.length === 0 && !busy && !needsNotice;

  const focusComposer = () => textarea.current?.focus();
  // The strip's owner can outlive this composer, which fires no blur when it goes away.
  const release = useStableCallback(() => onInteractChange(false, "composer"));
  const releaseOnUnmount = useStableCallback((_node: HTMLElement | null) => release);
  const ghost = useComposerGhost({
    text,
    busy,
    suggestions,
    focusComposer,
  });
  const showsSuggestions = !folded && !busy;
  const soleGhostItem =
    showsSuggestions && ghost.text !== null && isOnlyGhost(suggestions) ? (items[0] ?? null) : null;
  const ghostReplacesStrip = soleGhostItem !== null;

  const send = (background: boolean) => {
    if (!canSend) return;
    if (background) newThread.onLaunchBackground();
    else newThread.onLaunchForeground();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { selectionStart, selectionEnd } = event.currentTarget;
    const action = resolveComposerKeyAction(event.nativeEvent, {
      text,
      selectionStart,
      selectionEnd,
      ghostText: ghost.text,
      // An open menu holds the focus, so its keys never get here.
      popoverOpen: false,
    });
    if (action === "ignore") return;
    event.preventDefault();
    if (action === "accept-ghost") ghost.accept();
    else if (action === "dismiss-ghost") ghost.dismiss();
    else if (action === "send-foreground") send(false);
    else if (action === "send-background") send(true);
    else if (action === "blur-to-pane") {
      if (onEscapeToPane === undefined) event.currentTarget.blur();
      else onEscapeToPane();
    }
  };

  /** Menus are drawn elsewhere on the page, and folding while one is open would close it. */
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    const { currentTarget, relatedTarget: next, target } = event;
    const stays =
      next === null
        ? !currentTarget.contains(target) || target.ownerDocument.activeElement === target
        : currentTarget.contains(next) || next.closest(POPUPS) !== null;
    if (!stays) setEngaged(false);
  };
  /** A press on the card keeps the focus in the textarea, or brings it there. */
  const onMouseDown = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (!event.currentTarget.contains(target) || target === textarea.current) return;
    event.preventDefault();
    if (target.closest("button") === null) focusComposer();
  };

  const sendButtons = (
    <ComposerSendButtons disabled={!canSend} showBackground={!folded} onSend={send} />
  );
  const placeholder =
    newThread.selectedProject === null
      ? "Describe a task for a new thread…"
      : `Start a new thread in ${newThread.selectedProject.title}…`;

  return (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col">
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <section
            ref={releaseOnUnmount}
            aria-label="Composer"
            aria-busy={busy || undefined}
            tabIndex={-1}
            onFocus={() => setEngaged(true)}
            onBlur={onBlur}
            onMouseDown={onMouseDown}
            className="@container flex w-full flex-col gap-3 rounded-2xl px-4 py-3 outline-none has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-(--comb-action-ink)/80 has-[textarea:focus-visible]:ring-inset"
          >
            {folded ? null : (
              <>
                <NewThreadHeader
                  project={newThread.selectedProject}
                  busy={busy}
                  onOpenFullDraft={newThread.onOpenFullDraft}
                />
                <NewThreadNotices newThread={newThread} focusComposer={focusComposer} />
              </>
            )}
            {!showsSuggestions || ghostReplacesStrip ? null : (
              <SuggestionStrip
                items={items}
                onClickChip={(id) => {
                  focusComposer();
                  suggestions.onClickChip(id);
                }}
                onDismiss={suggestions.onDismiss}
                onInteractChange={onInteractChange}
                focusComposer={focusComposer}
              />
            )}

            {/* The padding is out here since the ghost lies on the top edge of the textarea. */}
            <div className={cn("flex items-center gap-2", !folded && "py-1")}>
              {folded ? (
                <SquarePenIcon aria-hidden className="size-4 text-muted-foreground" />
              ) : null}
              <div className="relative flex min-w-0 flex-1">
                <textarea
                  ref={(node) => {
                    textarea.current = node;
                    return composerRef(node);
                  }}
                  rows={1}
                  value={text}
                  // Never `disabled`, which would drop the focus and leave a folded composer shut.
                  readOnly={busy}
                  aria-label="New thread prompt"
                  placeholder={ghost.text === null ? placeholder : ""}
                  onChange={(event) => {
                    ghost.onEdit();
                    newThread.setText(event.currentTarget.value);
                  }}
                  onKeyDown={onKeyDown}
                  onFocus={() => onInteractChange(true, "composer")}
                  onBlur={() => onInteractChange(false, "composer")}
                  onCompositionStart={() => ghost.setComposing(true)}
                  onCompositionEnd={() => ghost.setComposing(false)}
                  className="field-sizing-content max-h-40 min-h-6 w-full resize-none bg-transparent px-1 text-sm leading-relaxed text-foreground outline-none placeholder:text-(--comb-capacity-ink) read-only:opacity-60"
                />
                <ComposerGhost
                  prompt={ghost.prompt}
                  state={ghost.state}
                  tabbable={soleGhostItem !== null}
                  onInteractChange={soleGhostItem === null ? undefined : onInteractChange}
                  onAccept={
                    soleGhostItem === null
                      ? ghost.accept
                      : () => {
                          focusComposer();
                          suggestions.onClickChip(soleGhostItem.id);
                        }
                  }
                />
              </div>
              {ghostReplacesStrip ? (
                <GhostDismissButton onDismiss={ghost.dismiss} focusComposer={focusComposer} />
              ) : null}
              {folded ? sendButtons : null}
            </div>
            {folded ? null : (
              <div className="flex items-end justify-between gap-2">
                <NewThreadControls {...newThread} />
                {sendButtons}
              </div>
            )}
          </section>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}
