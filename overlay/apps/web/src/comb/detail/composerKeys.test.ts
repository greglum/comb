import { describe, expect, it } from "vite-plus/test";

import {
  type ComposerKeyEvent,
  type ComposerKeyState,
  type GhostState,
  resolveComposerKeyAction,
  visibleGhostText,
} from "./composerKeys";

const press = (
  key: string,
  event: Partial<ComposerKeyEvent> = {},
  state: Partial<ComposerKeyState> = {},
) =>
  resolveComposerKeyAction(
    {
      key,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 0,
      ...event,
    },
    {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
      ghostText: "Run the tests",
      popoverOpen: false,
      ...state,
    },
  );

describe("resolveComposerKeyAction", () => {
  it.each(["Enter", "Tab", "ArrowRight", "Escape"])("leaves %s to an IME", (key) => {
    expect(press(key, { isComposing: true })).toBe("ignore");
    expect(press(key, { keyCode: 229 })).toBe("ignore");
  });

  it.each(["Tab", "ArrowRight"])("accepts the ghost with a plain %s in an empty box", (key) => {
    expect(press(key)).toBe("accept-ghost");
    expect(press(key, {}, { ghostText: null })).toBe("ignore");
    expect(press(key, {}, { text: "hi" })).toBe("ignore");
    expect(press(key, {}, { selectionEnd: 2 })).toBe("ignore");
    expect(press(key, {}, { popoverOpen: true })).toBe("ignore");
    expect(press(key, { shiftKey: true })).toBe("ignore");
    expect(press(key, { altKey: true })).toBe("ignore");
    expect(press(key, { metaKey: true })).toBe("ignore");
    expect(press(key, { ctrlKey: true })).toBe("ignore");
  });

  it("closes one thing per Escape and never touches the draft", () => {
    expect(press("Escape", {}, { popoverOpen: true })).toBe("ignore");
    expect(press("Escape")).toBe("dismiss-ghost");
    expect(press("Escape", {}, { ghostText: null, text: "draft" })).toBe("blur-to-pane");
  });

  it("sends in the background with a modifier", () => {
    expect(press("Enter")).toBe("send-foreground");
    expect(press("Enter", { metaKey: true })).toBe("send-background");
    expect(press("Enter", { ctrlKey: true })).toBe("send-background");
  });

  it("adds a line with Shift+Enter, and swallows a held Enter", () => {
    expect(press("Enter", { shiftKey: true })).toBe("ignore");
    expect(press("Enter", { shiftKey: true, metaKey: true })).toBe("ignore");
    expect(press("Enter", { repeat: true })).toBe("consume");
    expect(press("Enter", { repeat: true, metaKey: true })).toBe("consume");
  });
});

const EMPTY_BOX: GhostState = {
  draft: "",
  busy: false,
  composing: false,
};

describe("visibleGhostText", () => {
  it("shows a suggestion in an empty box", () => {
    expect(visibleGhostText("Run the tests", EMPTY_BOX)).toBe("Run the tests");
    expect(visibleGhostText(" ", EMPTY_BOX)).toBeNull();
  });

  it.each<Partial<GhostState>>([{ draft: " " }, { busy: true }, { composing: true }])(
    "hides it for %o",
    (state) => {
      expect(visibleGhostText("Run the tests", { ...EMPTY_BOX, ...state })).toBeNull();
    },
  );
});
