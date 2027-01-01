export type ComposerKeyAction =
  | "ignore"
  /** Prevent the key's default and do nothing else, so a held Enter adds no newlines. */
  | "consume"
  | "accept-ghost"
  | "dismiss-ghost"
  | "blur-to-pane"
  | "send-foreground"
  | "send-background";

/** Fields of the native event; React's synthetic one has no `isComposing`. */
export type ComposerKeyEvent = Pick<
  KeyboardEvent,
  "key" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "repeat" | "isComposing" | "keyCode"
>;

export interface ComposerKeyState {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  /** What `visibleGhostText` returned for the ghost on screen. */
  readonly ghostText: string | null;
  readonly popoverOpen: boolean;
}

export interface GhostState {
  readonly draft: string;
  readonly busy: boolean;
  readonly composing: boolean;
}

/** The suggested prompt while it may show. The keys and the overlay share it, so Tab never takes a hidden one. */
export function visibleGhostText(prompt: string | null, state: GhostState): string | null {
  return prompt !== null &&
    prompt.trim().length > 0 &&
    state.draft.length === 0 &&
    !state.busy &&
    !state.composing
    ? prompt
    : null;
}

export function resolveComposerKeyAction(
  event: ComposerKeyEvent,
  state: ComposerKeyState,
): ComposerKeyAction {
  // Safari ends composition before this keydown, so only keyCode 229 marks an IME commit.
  if (event.isComposing || event.keyCode === 229) return "ignore";
  const modified = event.shiftKey || event.altKey || event.metaKey || event.ctrlKey;

  switch (event.key) {
    case "Tab":
    case "ArrowRight":
      return !modified &&
        !state.popoverOpen &&
        state.ghostText !== null &&
        state.text.length === 0 &&
        state.selectionStart === 0 &&
        state.selectionEnd === 0
        ? "accept-ghost"
        : "ignore";
    case "Escape":
      if (state.popoverOpen) return "ignore";
      if (state.ghostText !== null) return "dismiss-ghost";
      return "blur-to-pane";
    case "Enter":
      if (event.shiftKey) return "ignore";
      if (event.repeat) return "consume";
      if (event.metaKey || event.ctrlKey) return "send-background";
      return event.altKey ? "ignore" : "send-foreground";
    default:
      return "ignore";
  }
}
