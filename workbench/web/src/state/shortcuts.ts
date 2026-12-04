// Key chords the page keeps for itself: switching sessions and opening panels. They work from
// the terminal too, where keystrokes would otherwise go to the session's program.
import { terminals } from "@/terminal/term";

export type ShortcutHandler = (e: KeyboardEvent) => boolean;

/** The page handles these wherever the person is typing, forms included. */
const chords: ShortcutHandler[] = [];
/** These only outside forms and inputs. */
const plain: ShortcutHandler[] = [];

export function addChord(handler: ShortcutHandler): () => void {
  chords.push(handler);
  return () => {
    const i = chords.indexOf(handler);
    if (i >= 0) chords.splice(i, 1);
  };
}

export function addPlain(handler: ShortcutHandler): () => void {
  plain.push(handler);
  return () => {
    const i = plain.indexOf(handler);
    if (i >= 0) plain.splice(i, 1);
  };
}

/** Runs the handlers, the most recently added first. True when one of them handled the key. */
export function dispatchShortcut(e: KeyboardEvent): boolean {
  for (const list of [chords, plain]) {
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!(e)) return true;
  }
  return false;
}

const command = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey;

export function isCommand(e: KeyboardEvent): boolean {
  return command(e);
}

terminals.onKey = dispatchShortcut;

window.addEventListener(
  "keydown",
  (e) => {
    if (e.defaultPrevented) return;
    // In a terminal the chord went through the terminal's own handler already.
    if (e.target instanceof Element && e.target.closest(".term-pane")) return;
    let typing = false;
    if (e.target instanceof Element) {
      const control = e.target.closest("input, textarea, select, [contenteditable='true']");
      typing = !!control;
    }
    for (let i = chords.length - 1; i >= 0; i--) if (chords[i]!(e)) {
      e.preventDefault();
      return;
    }
    if (typing) return;
    for (let i = plain.length - 1; i >= 0; i--) if (plain[i]!(e)) {
      e.preventDefault();
      return;
    }
  },
  true,
);
