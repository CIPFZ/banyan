// The clipboard of the page. The browser's Clipboard API is there only in a secure context (https or
// localhost): the owner opens the workbench by this machine's address over http, where there is none,
// and on 2026-12-11 nothing that copied from a Claude Code session reached the clipboard. The older
// way, a copy command on a helper field, works there too while the person has just used the page
// (which they have when a program asks the terminal to copy what they selected); a paste needs no
// API at all: the browser pastes into the terminal's own field and the terminal library sends it.

/** On a Mac: ⌘ is the key people copy and paste with; Ctrl+C is the program's interrupt there. */
export const isMac = (): boolean =>
  typeof navigator !== "undefined" && (typeof navigator.platform === "string" && navigator.platform ? /Mac|iPhone|iPad|iPod/i.test(navigator.platform) : /\bMac\b/i.test(navigator.userAgent));

/** Whether the browser's Clipboard API is there (a secure context) and may be tried. */
export const hasClipboardApi = (): boolean => typeof navigator !== "undefined" && window.isSecureContext && typeof navigator.clipboard?.writeText === "function";

/** Puts text on the clipboard: with the Clipboard API, and if it is not there or refuses, with a copy
 *  command on a helper field. Resolves to whether the text is on the clipboard. */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (hasClipboardApi()) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* refused: the older way */
    }
  }
  return copyByCommand(text);
}

function copyByCommand(text: string): boolean {
  const back = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  // Not on screen, but still in the document: a field that is display: none cannot be selected.
  field.style.position = "fixed";
  field.style.top = "0";
  field.style.left = "0";
  field.style.width = "1px";
  field.style.height = "1px";
  field.style.padding = "0";
  field.style.border = "0";
  field.style.opacity = "0";
  document.body.append(field);
  let ok = false;
  try {
    field.select();
    field.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  field.remove();
  // The keyboard goes back to where it was (the terminal's own field, usually).
  try {
    back?.focus({ preventScroll: true });
  } catch {
    /* nothing to give the keyboard back to */
  }
  return ok;
}
