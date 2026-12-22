import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { EssmanEditor } from "@essman/editor";

/** Why the editor refused an address: it names what is allowed. */
export const LINK_REFUSED =
  "This address can't be a link. Use a web address (https://…), an email (mailto:…), a phone number (tel:…) or a #bookmark.";
/** A new link was submitted without an address. */
export const LINK_EMPTY = "Enter an address, or press Escape to cancel.";

/** A scheme, judged without regard to case, as the engine judges it (`safeLinkTarget`). */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** A dot with a non-empty label on each side. */
const DOTTED = /[^.\s]+\.[^.\s]+/;

/**
 * The address to hand to `commands.link`, trimmed. An address typed without
 * a scheme is completed to `https://` when it is a web address a person would
 * type (PD-13): no scheme, not a `#bookmark` or a path, no space and no `@`
 * (not an email), and a dot between two labels before the first `/`, `?` or
 * `#`. Everything else is returned as typed, for the editor to accept or
 * refuse; this is not a safety check.
 */
export function completeLinkAddress(input: string): string {
  const text = input.trim();
  if (SCHEME.test(text) || /^[#/]/.test(text) || /[\s@]/.test(text)) return text;
  const end = text.search(/[/?#]/);
  const host = end < 0 ? text : text.slice(0, end);
  return DOTTED.test(host) ? `https://${text}` : text;
}

const CSS = `
.essman-link-field{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding-bottom:4px}
.essman-link-field input{flex:1;min-width:0;height:28px;border:1px solid #dadce0;border-radius:4px;padding:0 8px;font:inherit;color:inherit;background:#fff}
.essman-link-field input:focus{outline:2px solid #a8c7fa;outline-offset:-1px;border-color:#a8c7fa}
.essman-link-field button[type=submit]{flex:none;width:auto}
.essman-link-field .essman-menu-error{flex-basis:100%;margin:0;padding:0 2px 4px;font-size:12px;color:#b3261e}
`;

let cssInjected = false;
function useLinkFieldCss() {
  if (cssInjected || typeof document === "undefined") return;
  const s = document.createElement("style");
  s.textContent = CSS;
  document.head.appendChild(s);
  cssInjected = true;
}

export interface LinkFieldProps {
  /** The editor the address is applied to. */
  editor: EssmanEditor;
  /** The address in the field. The caller keeps it, so typing survives the caller's re-renders. */
  value: string;
  /** The message under the field, or null for none. */
  error: string | null;
  /** The selection is on a link already: an empty address then removes it. */
  existing: boolean;
  onChange: (value: string) => void;
  /** The address was not applied; show the message and keep the field open. */
  onError: (error: string) => void;
  /** The editor applied the address, or removed the link. The caller closes the field. */
  onDone: () => void;
  /** Escape. The caller closes the field without a change. */
  onCancel: () => void;
  /** Receives the input, for the caller to focus it when the field opens. */
  inputRef: RefObject<HTMLInputElement | null>;
}

/**
 * The link address field of the context menu and the toolbar: an input, an OK
 * button and the message. Enter or OK applies the address to the selection.
 * Internal to `@essman/react`.
 */
export function LinkField({ editor, value, error, existing, onChange, onError, onDone, onCancel, inputRef }: LinkFieldProps) {
  useLinkFieldCss();

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!value.trim() && !existing) {
      onError(LINK_EMPTY);
      return;
    }
    const href = completeLinkAddress(value);
    if (editor.commands.link(href || null)) onDone();
    else {
      // exec puts the focus on the document; the message invites a correction, so the field takes it back.
      onError(LINK_REFUSED);
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  // Escape is this field's to answer, so the surrounding menu or toolbar does not also act on it.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  };

  return (
    <form className="essman-menu-link essman-link-field" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <input
        ref={inputRef}
        type="url"
        aria-label="Link address"
        aria-invalid={error ? true : undefined}
        placeholder="https://"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button type="submit" title="Apply" aria-label="Apply link">OK</button>
      {error && <p role="alert" className="essman-menu-error">{error}</p>}
    </form>
  );
}
