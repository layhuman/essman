import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { tableCommands, type EssmanEditor, type StoryKind } from "@essman/editor";
import { Icon, type IconName } from "./icons.js";

/** One entry of the context menu. */
export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: IconName;
  /** Greyed out and skipped by the arrow keys. */
  disabled?: boolean;
}

/** An open context menu: where it was opened (viewport pixels) and what it offers. */
export interface ContextMenuState {
  x: number;
  y: number;
  /** The page and area the menu was opened on (print layout only). */
  zone: { page: number; zone: StoryKind | "body" } | null;
  /** The entries, in groups; groups are drawn with a divider between them. */
  groups: ContextMenuItem[][];
}

export interface ContextMenuProps {
  /** The editor the entries act on. */
  editor: EssmanEditor;
  /** The menu to show, or null for none. */
  open: ContextMenuState | null;
  /** Called when the menu closes itself (Escape, an entry, a click outside, a scroll). `restoreFocus` puts the focus back on the document. */
  onClose: (restoreFocus?: boolean) => void;
}

export interface ContextMenuApi {
  /** The menu to render with `<ContextMenu>`, or null while it is closed. */
  open: ContextMenuState | null;
  /** Attach to the editor's host element: a right-click opens the menu. */
  onContextMenu: (event: ReactMouseEvent) => void;
  /** Attach to the editor's host element: Shift+F10 and the Menu key open the menu at the caret. */
  onKeyDown: (event: ReactKeyboardEvent) => void;
  /** Open the menu at viewport coordinates, without moving the cursor. */
  openAt: (x: number, y: number) => void;
  /** Close the menu; `restoreFocus` (the default) puts the focus back on the document. */
  close: (restoreFocus?: boolean) => void;
}

const CSS = `
.essman-menu{position:fixed;z-index:1000;min-width:200px;max-width:min(320px,calc(100vw - 8px));max-height:calc(100vh - 8px);overflow:auto;padding:4px;border:1px solid #dadce0;border-radius:8px;background:#fff;box-shadow:0 4px 16px rgba(0,0,0,.2);font:13px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124}
.essman-menu:focus{outline:none}
.essman-menu button{display:flex;align-items:center;gap:8px;width:100%;min-height:28px;padding:5px 10px 5px 8px;border:0;border-radius:6px;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;white-space:nowrap}
.essman-menu button:hover{background:#e8eaed}
.essman-menu button:focus{background:#e8eaed;outline:none;box-shadow:inset 0 0 0 2px #a8c7fa}
.essman-menu button[disabled]{opacity:.4;cursor:default;background:none;box-shadow:none}
.essman-menu .essman-menu-icon{display:inline-flex;width:16px;height:16px;flex:none;color:#5f6368}
.essman-menu [role="separator"]{height:0;margin:5px -4px;border-top:1px solid #e8eaed}
.essman-menu .essman-menu-link{display:flex;align-items:center;gap:4px;padding-bottom:4px}
.essman-menu .essman-menu-link input{flex:1;min-width:0;height:28px;border:1px solid #dadce0;border-radius:4px;padding:0 8px;font:inherit;color:inherit;background:#fff}
.essman-menu .essman-menu-link input:focus{outline:2px solid #a8c7fa;outline-offset:-1px;border-color:#a8c7fa}
.essman-menu .essman-menu-error{margin:0;padding:0 2px 4px;font-size:12px;color:#b3261e}
.essman-menu .essman-menu-notice{display:block;max-width:280px;padding:8px 10px;white-space:normal}
`;

let cssInjected = false;
function useMenuCss() {
  if (cssInjected || typeof document === "undefined") return;
  const s = document.createElement("style");
  s.textContent = CSS;
  document.head.appendChild(s);
  cssInjected = true;
}

const modKey = () => (typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/.test(navigator.platform) ? "\u2318" : "Ctrl");

/** True when the selection is inside a table cell (the row commands apply). */
function inTable(editor: EssmanEditor): boolean {
  const $from = editor.activeView.state.selection.$from;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "table_cell") return true;
  return false;
}

/** The menu to open at a point: its entries depend on what was clicked. */
function groupsAt(editor: EssmanEditor, x: number, y: number): ContextMenuState {
  const editable = editor.activeView.editable;
  const empty = editor.activeView.state.selection.empty;
  const onLink = editor.formatState().link;
  const editing = editor.headerFooter !== null;
  const zone = editing ? null : editor.zoneAt({ clientY: y });
  const groups: ContextMenuItem[][] = [
    editable
      ? [
          { id: "cut", label: "Cut", icon: "cut", disabled: empty },
          { id: "copy", label: "Copy", icon: "copy", disabled: empty },
          { id: "paste", label: "Paste", icon: "paste" },
        ]
      : [{ id: "copy", label: "Copy", icon: "copy", disabled: empty }],
  ];
  if (editable) {
    const link: ContextMenuItem[] = [];
    if (onLink) link.push({ id: "edit-link", label: "Edit link\u2026", icon: "link" }, { id: "remove-link", label: "Remove link" });
    else if (!empty) link.push({ id: "add-link", label: "Add link\u2026", icon: "link" });
    if (link.length) groups.push(link);
    if (inTable(editor))
      groups.push([
        { id: "row-above", label: "Insert row above" },
        { id: "row-below", label: "Insert row below" },
        { id: "delete-row", label: "Delete row" },
        { id: "delete-table", label: "Delete table" },
      ]);
    if (editing) groups.push([{ id: "close-hf", label: "Close header and footer" }]);
    else if (zone?.zone === "header") groups.push([{ id: "edit-header", label: "Edit header" }]);
    else if (zone?.zone === "footer") groups.push([{ id: "edit-footer", label: "Edit footer" }]);
  }
  return { x, y, zone, groups };
}

/** Cut and copy go through the browser's own command on the focused view, so essman's clipboard data is kept. */
function copyOrCut(editor: EssmanEditor, kind: "copy" | "cut"): boolean {
  editor.focus();
  return editor.root.ownerDocument.execCommand(kind);
}

/**
 * Paste through `navigator.clipboard`: read the clipboard and hand the
 * content to the view being edited. Resolves to the notice to show when the
 * browser refuses or the clipboard has no text, or null on success.
 */
async function pasteFromMenu(editor: EssmanEditor): Promise<string | null> {
  const clip = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  const blocked = `Your browser did not let the menu read the clipboard. Press ${modKey()}+V to paste.`;
  if (!clip || (typeof clip.read !== "function" && typeof clip.readText !== "function")) return blocked;
  let html: string | null = null;
  let text = "";
  try {
    if (typeof clip.read === "function") {
      for (const item of await clip.read()) {
        if (item.types.includes("text/html")) {
          html = await (await item.getType("text/html")).text();
          break;
        }
      }
      if (html === null) {
        for (const item of await clip.read()) {
          if (item.types.includes("text/plain")) {
            text = await (await item.getType("text/plain")).text();
            break;
          }
        }
      }
    } else {
      text = await clip.readText();
    }
  } catch {
    return blocked;
  }
  if (html === null && !text) return "The clipboard has nothing to paste.";
  const view = editor.activeView;
  view.focus();
  const ok = html !== null ? view.pasteHTML(html) : view.pasteText(text);
  return ok ? null : "The clipboard has nothing to paste.";
}

/**
 * The right-click menu. Render it with the state of
 * `useContextMenu(editor)`; the entries run on the editor's public API.
 */
export function ContextMenu({ editor, open, onClose }: ContextMenuProps) {
  useMenuCss();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState<{ value: string; existing: boolean; error: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // A new opening resets the field and any notice.
  useEffect(() => {
    setLink(null);
    setNotice(null);
  }, [open]);

  /**
   * Place the card and pull it back inside the window at every edge. React
   * calls the ref again after each render (the function is new each time), so
   * the menu is re-placed when the link field or a notice changes its size.
   */
  const place = (el: HTMLDivElement | null) => {
    rootRef.current = el;
    if (!el || !open) return;
    const win = el.ownerDocument.defaultView ?? window;
    const r = el.getBoundingClientRect();
    const margin = 8;
    let dx = Math.min(0, win.innerWidth - margin - r.right);
    let dy = Math.min(0, win.innerHeight - margin - r.bottom);
    if (r.left + dx < margin) dx = margin - r.left;
    if (r.top + dy < margin) dy = margin - r.top;
    if (dx || dy) {
      el.style.left = `${open.x + dx}px`;
      el.style.top = `${open.y + dy}px`;
    }
  };

  // Keyboard focus: the field when it is open, else the first available entry.
  useLayoutEffect(() => {
    if (!open || notice) return;
    if (link) {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
      return;
    }
    const first = rootRef.current?.querySelector<HTMLElement>("button:not([disabled])");
    if (first) first.focus({ preventScroll: true });
    else rootRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, link !== null, notice]);

  // A click outside, a scroll of the document or a resize closes the menu.
  useEffect(() => {
    if (!open) return;
    const doc = rootRef.current?.ownerDocument;
    if (!doc) return;
    const win = doc.defaultView ?? window;
    const outside = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) closeRef.current(false);
    };
    // A scroll inside the menu (the link field is a scroll container of its own) does not count.
    const onScroll = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) closeRef.current(false);
    };
    const close = () => closeRef.current(false);
    doc.addEventListener("pointerdown", outside, true);
    win.addEventListener("scroll", onScroll, true);
    win.addEventListener("resize", close);
    return () => {
      doc.removeEventListener("pointerdown", outside, true);
      win.removeEventListener("scroll", onScroll, true);
      win.removeEventListener("resize", close);
    };
  }, [open]);

  // A notice hands the focus back to the document straight away, so the
  // shortcut in the message works; the next key, click or scroll dismisses it.
  useEffect(() => {
    if (!notice || !open) return;
    editor.focus();
    const dismiss = () => closeRef.current(true);
    const timer = window.setTimeout(dismiss, 5000);
    const doc = rootRef.current?.ownerDocument ?? document;
    const win = doc.defaultView ?? window;
    const once = { capture: true, once: true } as const;
    win.addEventListener("keydown", dismiss, once);
    win.addEventListener("pointerdown", dismiss, once);
    win.addEventListener("scroll", dismiss, once);
    return () => {
      window.clearTimeout(timer);
      win.removeEventListener("keydown", dismiss, once);
      win.removeEventListener("pointerdown", dismiss, once);
      win.removeEventListener("scroll", dismiss, once);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notice, open]);

  const run = (item: ContextMenuItem) => {
    if (item.disabled) return;
    switch (item.id) {
      case "add-link":
        setLink({ value: "", existing: false, error: null });
        return;
      case "edit-link":
        setLink({ value: editor.formatState().link ?? "", existing: true, error: null });
        return;
      case "remove-link":
        onClose(false);
        editor.commands.link(null);
        return;
      case "edit-header":
        onClose(false);
        editor.commands.editHeader(open?.zone?.page ?? 0);
        return;
      case "edit-footer":
        onClose(false);
        editor.commands.editFooter(open?.zone?.page ?? 0);
        return;
      case "close-hf":
        onClose(false);
        editor.commands.closeHeaderFooter();
        return;
      case "row-above":
        onClose(false);
        editor.exec(tableCommands.addRowBefore);
        return;
      case "row-below":
        onClose(false);
        editor.exec(tableCommands.addRowAfter);
        return;
      case "delete-row":
        onClose(false);
        editor.exec(tableCommands.deleteRow);
        return;
      case "delete-table":
        onClose(false);
        editor.exec(tableCommands.deleteTable);
        return;
      case "cut":
      case "copy": {
        const ok = copyOrCut(editor, item.id);
        if (ok) onClose(true);
        else {
          setLink(null);
          setNotice(
            item.id === "copy"
              ? `Your browser did not let the menu copy. Press ${modKey()}+C to copy.`
              : `Your browser did not let the menu cut. Press ${modKey()}+X to cut.`,
          );
        }
        return;
      }
      case "paste":
        void pasteFromMenu(editor).then((failed) => {
          if (failed === null) onClose(true);
          else {
            setLink(null);
            setNotice(failed);
          }
        });
        return;
    }
  };

  const submitLink = (e: FormEvent) => {
    e.preventDefault();
    if (!link) return;
    const href = link.value.trim();
    if (!href && !link.existing) {
      setLink({ ...link, error: "Enter an address, or press Escape to cancel." });
      return;
    }
    if (editor.commands.link(href || null)) onClose(true);
    else {
      // exec puts the focus on the document; the message invites a correction, so the field takes it back.
      setLink({ ...link, error: "This address is not allowed." });
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!open) return;
      if (e.key === "Escape") {
      e.preventDefault();
      if (notice) closeRef.current(true);
      else if (link) {
        setLink(null);
        const first = rootRef.current?.querySelector<HTMLElement>("button:not([disabled])");
        (first ?? rootRef.current)?.focus({ preventScroll: true });
      } else closeRef.current(true);
      return;
    }
    if (notice) return;
    const focusables = () => [...rootRef.current!.querySelectorAll<HTMLElement>("button:not([disabled]), input")];
    const move = (dir: 1 | -1) => {
      const all = focusables();
      if (!all.length) return;
      const at = all.indexOf(rootRef.current!.ownerDocument.activeElement as HTMLElement);
      all[(at + dir + all.length) % all.length]?.focus({ preventScroll: true });
      e.preventDefault();
    };
    if (e.key === "ArrowDown") move(1);
    else if (e.key === "ArrowUp") move(-1);
    else if (e.key === "Home") {
      focusables()[0]?.focus({ preventScroll: true });
      e.preventDefault();
    } else if (e.key === "End") {
      const all = focusables();
      all[all.length - 1]?.focus({ preventScroll: true });
      e.preventDefault();
    } else if (e.key === "Tab" && !link) closeRef.current(false);
  };

  if (!open) return null;
  return (
    <div ref={place} className="essman-menu" style={{ left: open.x, top: open.y }} tabIndex={-1} onKeyDown={onKeyDown}>
      {notice ? (
        <div className="essman-menu-notice" role="status">{notice}</div>
      ) : (
        <>
          {link && (
            <form className="essman-menu-link" onSubmit={submitLink} noValidate>
              <input
                ref={inputRef}
                type="url"
                aria-label="Link address"
                aria-invalid={link.error ? true : undefined}
                placeholder="https://"
                spellCheck={false}
                value={link.value}
                onChange={(e) => setLink({ ...link, value: e.target.value })}
              />
              <button type="submit" title="Apply" aria-label="Apply link">OK</button>
              {link.error && (
                <p role="alert" className="essman-menu-error">{link.error}</p>
              )}
            </form>
          )}
          <div role="menu" aria-label="Document menu">
            {open.groups.map((group, gi) => (
              <Fragment key={gi}>
                {gi > 0 && <div role="separator" />}
                {group.map((item) => (
                  <button key={item.id} type="button" role="menuitem" disabled={item.disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => run(item)}>
                    <span className="essman-menu-icon">{item.icon ? <Icon name={item.icon} /> : null}</span>
                    <span>{item.label}</span>
                  </button>
                ))}
              </Fragment>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The behaviour of the right-click menu: attach the two handlers to the
 * editor's host element and render `<ContextMenu editor={editor} open={api.open} onClose={api.close} />`.
 */
export function useContextMenu(editor: EssmanEditor | null, enabled: boolean): ContextMenuApi {
  const [open, setOpen] = useState<ContextMenuState | null>(null);
  const ref = useRef({ editor, enabled });
  ref.current = { editor, enabled };

  const close = (restoreFocus = true) => {
    setOpen(null);
    const ed = ref.current.editor;
    if (!ed) return;
    if (restoreFocus) {
      ed.focus();
    } else if (document.activeElement && ed.root.contains(document.activeElement) === false && (document.activeElement as HTMLElement).closest?.(".essman-menu")) {
      (document.activeElement as HTMLElement).blur();
    }
  };

  const openAt = (x: number, y: number) => {
    const ed = ref.current.editor;
    if (ed) setOpen(groupsAt(ed, x, y));
  };

  const onContextMenu = (e: ReactMouseEvent) => {
    const { editor: ed, enabled: on } = ref.current;
    if (!ed || !on) return;
    // Ctrl+right-click, and any right-click outside the document, keep the browser's own menu.
    if ((e.ctrlKey && e.button === 2) || !ed.page.contains(e.target as Node)) return;
    e.preventDefault();
    // A right-click outside the selection moves the cursor there first.
    ed.placeCursor(e.clientX, e.clientY);
    setOpen(groupsAt(ed, e.clientX, e.clientY));
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const { editor: ed, enabled: on } = ref.current;
    if (!ed || !on || e.repeat) return;
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
      e.preventDefault();
      const view = ed.activeView;
      let x = 0;
      let y = 0;
      try {
        const at = view.coordsAtPos(view.state.selection.head);
        x = at.left;
        y = at.bottom;
      } catch {
        // An unrendered caret: the menu is clamped into the window anyway.
      }
      setOpen(groupsAt(ed, x, y));
    }
  };

  return { open, onContextMenu, onKeyDown, openAt, close };
}
