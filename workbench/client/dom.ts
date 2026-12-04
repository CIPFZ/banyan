// Small helpers for building DOM without a framework.
type Child = Node | string | number | null | undefined | false;

export type Attrs = Record<string, unknown>;

type ElementOf<T extends string> = T extends "input"
  ? HTMLInputElement
  : T extends "select"
    ? HTMLSelectElement
    : T extends "textarea"
      ? HTMLTextAreaElement
      : T extends "button"
        ? HTMLButtonElement
        : T extends "dialog"
          ? HTMLDialogElement
          : HTMLElement;

/** `class`, `dataset`, `style`, `$<event>` (listener); other keys are attributes or properties. */
export function h<T extends string>(tag: T, attrs?: Attrs | null, ...children: Child[]): ElementOf<T>;
export function h(tag: string, attrs?: Attrs | null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") el.className = String(value);
    else if (key === "dataset") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) el.dataset[k] = String(v);
    } else if (key === "style") Object.assign(el.style, value);
    else if (key.startsWith("$")) el.addEventListener(key.slice(1), value as EventListener);
    else if (["value", "checked", "disabled", "selected", "readOnly"].includes(key)) {
      (el as unknown as Record<string, unknown>)[key] = value;
    } else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  const parts = children.filter((c): c is Node | string | number => c !== null && c !== undefined && c !== false);
  el.append(...parts.map((c) => (typeof c === "number" ? String(c) : c)));
  return el;
}

export function clear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function button(label: string, onClick: () => void, cls = ""): HTMLButtonElement {
  return h("button", { type: "button", class: cls, $click: onClick }, label);
}

export function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  if (!control.id) control.id = `f-${Math.random().toString(36).slice(2, 8)}`;
  const lab = h("label", { for: control.id }, label);
  return h("div", { class: "field" }, lab, control, hint ? h("div", { class: "hint" }, hint) : null);
}
