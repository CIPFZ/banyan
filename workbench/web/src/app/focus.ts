// Where the keyboard goes after something the page opened on its own has closed: a menu, a
// dialog, a list. With a session on screen it goes back to that session's terminal, because the
// person was typing there; without one, focus returns to what opened it.
import { getRoute } from "@/state/route";
import { terminals } from "@/terminal/term";

function toTheSession(): boolean {
  if (!getRoute().nodeId) return false;
  terminals.focus();
  return true;
}

/** For the `onCloseAutoFocus` of a menu. */
export function backToTerminal(e: Event): void {
  if (!toTheSession()) return;
  e.preventDefault();
}

/** What a menu was opened from when one of its items opened a dialog: the menu is gone by the time
 *  that dialog closes, and what the dialog gives the keyboard back to is what was focused when it
 *  opened, which was the menu's own item. */
let opener: HTMLElement | null = null;

/** From a menu item, just before it opens a dialog. */
export function rememberOpener(element: HTMLElement | null): void {
  opener = element;
}

/** For the `onCloseAutoFocus` of a dialog. */
export function backFromDialog(e: Event): void {
  if (toTheSession()) {
    e.preventDefault();
    return;
  }
  const back = opener;
  opener = null;
  // Only what can take the keyboard; otherwise where it was before is left to the dialog itself.
  if (back?.isConnected && back.tabIndex >= 0) {
    e.preventDefault();
    back.focus();
  }
}
