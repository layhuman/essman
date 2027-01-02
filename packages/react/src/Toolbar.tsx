import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { bodyBlocks, type EssmanEditor, type FormatState, type StyleOption } from "@essman/editor";
import { Icon } from "./icons.js";
import { LinkField } from "./LinkField.js";
import { createPageSetupState, PageSetupPanel, type PageSetupState } from "./PageSetup.js";
import { createPictureLayoutState, PictureLayoutPanel, type PictureLayoutState } from "./PictureLayout.js";

const FONTS = [
  "Aptos", "Arial", "Book Antiqua", "Calibri", "Cambria", "Century Schoolbook", "Courier New",
  "Garamond", "Georgia", "Palatino Linotype", "Tahoma", "Times New Roman", "Verdana",
];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
const HIGHLIGHTS: [string, string][] = [
  ["yellow", "#FFFF00"], ["green", "#00FF00"], ["cyan", "#00FFFF"], ["magenta", "#FF00FF"],
  ["blue", "#0000FF"], ["red", "#FF0000"], ["lightGray", "#C0C0C0"],
];

const CSS = `
.essman-toolbar{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:2px;padding:6px 8px;border-bottom:1px solid #dadce0;background:#f8f9fa;font:13px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124}
.essman-toolbar .grp{display:flex;flex-wrap:wrap;align-items:center;gap:2px;padding:0 6px;border-right:1px solid #dadce0}
.essman-toolbar .grp:last-child{border-right:0}
.essman-toolbar button{min-width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;gap:4px;white-space:nowrap;border:1px solid transparent;border-radius:4px;background:transparent;cursor:pointer;font:inherit;color:inherit;padding:0 6px}
.essman-toolbar button:hover{background:#e8eaed}
.essman-toolbar button:focus-visible,.essman-toolbar select:focus-visible{outline:2px solid #1a73e8;outline-offset:-1px}
.essman-toolbar button[aria-pressed="true"]{background:#d3e3fd;border-color:#a8c7fa}
.essman-toolbar button:disabled{opacity:.4;cursor:default}
.essman-toolbar select{height:28px;border:1px solid #dadce0;border-radius:4px;background:#fff;font:inherit;padding:0 4px}
.essman-toolbar input[type=color]{width:28px;height:28px;border:0;padding:0;background:none;cursor:pointer}
.essman-toolbar .sw{display:inline-block;width:12px;height:12px;border:1px solid #888;vertical-align:middle}
.essman-toolbar .essman-toolbar-link,.essman-toolbar .essman-toolbar-card{position:absolute;top:calc(100% + 4px);left:0;z-index:1000;box-sizing:border-box;width:min(320px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow-y:auto;padding:4px;border:1px solid #dadce0;border-radius:8px;background:#fff;box-shadow:0 4px 16px rgba(0,0,0,.2)}
`;

let cssInjected = false;
function useToolbarCss() {
  if (cssInjected || typeof document === "undefined") return;
  const s = document.createElement("style");
  s.textContent = CSS;
  document.head.appendChild(s);
  cssInjected = true;
}

function Btn(p: {
  title: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  /** The button opens something: `aria-expanded` says whether it is open. */
  expanded?: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  return (
    <button
      ref={p.buttonRef}
      type="button"
      title={p.title}
      aria-label={p.title}
      aria-pressed={p.pressed === undefined ? undefined : p.pressed}
      aria-expanded={p.expanded === undefined ? undefined : p.expanded}
      disabled={p.disabled}
      // Keep the editor's selection when clicking.
      onMouseDown={(e) => e.preventDefault()}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  );
}

export interface ToolbarProps {
  editor: EssmanEditor;
  format: FormatState;
  styles: StyleOption[];
  /** Currently open side panel tab, if the host uses `SidePanel`. */
  panel?: "comments" | "drafting" | null;
  /** Open the new-comment composer in the side panel. */
  onAddComment?: () => void;
  /** Toggle a side panel tab (`"comments"` or `"drafting"`). */
  onTogglePanel?: (tab: "comments" | "drafting") => void;
}

/** The toolbar's link field while it is open. */
interface LinkState {
  value: string;
  /** The selection was on a link when the field opened: an empty address removes it. */
  existing: boolean;
  error: string | null;
}

/**
 * Places a toolbar popover card under its button (pulled back inside the
 * window on resize), focuses its first control on open, and closes it on a
 * pointer press outside both the card and the button.
 */
function useToolbarCard(
  open: boolean,
  cardRef: RefObject<HTMLDivElement | null>,
  btnRef: RefObject<HTMLButtonElement | null>,
  focusRef: RefObject<HTMLElement | null>,
  selectOnOpen: boolean,
  onOutside: () => void,
) {
  const onOutsideRef = useRef(onOutside);
  onOutsideRef.current = onOutside;

  useLayoutEffect(() => {
    if (!open) return;
    const el = focusRef.current;
    el?.focus({ preventScroll: true });
    if (selectOnOpen && el instanceof HTMLInputElement) el.select();
  }, [open, focusRef, selectOnOpen]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    const btn = btnRef.current;
    if (!card || !btn) return;
    const doc = card.ownerDocument;
    const win = doc.defaultView ?? window;
    const place = () => {
      const bar = (card.offsetParent ?? card.parentElement)?.getBoundingClientRect();
      if (!bar) return;
      const margin = 8;
      const vw = doc.documentElement.clientWidth;
      const vh = doc.documentElement.clientHeight;
      const maxHeight = `${Math.max(0, vh - margin * 2)}px`;
      if (card.style.maxHeight !== maxHeight) card.style.maxHeight = maxHeight;
      const rect = card.getBoundingClientRect();
      const roomX = vw - margin - rect.width;
      const left = `${Math.max(margin, Math.min(btn.getBoundingClientRect().left, roomX)) - bar.left}px`;
      if (card.style.left !== left) card.style.left = left;
      const roomY = vh - margin - rect.height;
      const top = `${Math.max(margin, Math.min(bar.bottom + 4, roomY)) - bar.top}px`;
      if (card.style.top !== top) card.style.top = top;
    };
    place();
    win.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    observer?.observe(card);
    return () => {
      win.removeEventListener("resize", place);
      observer?.disconnect();
    };
  }, [open, cardRef, btnRef]);

  useEffect(() => {
    if (!open) return;
    const doc = cardRef.current?.ownerDocument;
    if (!doc) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!cardRef.current?.contains(target) && !btnRef.current?.contains(target)) onOutsideRef.current();
    };
    doc.addEventListener("pointerdown", outside, true);
    return () => doc.removeEventListener("pointerdown", outside, true);
  }, [open, cardRef, btnRef]);
}

/** Whether the document has more than one section, using the public API. */
function hasMultipleSections(editor: EssmanEditor): boolean {
  const blocks = bodyBlocks(editor.view.state.doc);
  if (blocks.some((b) => b.section > 0)) return true;
  const last = blocks[blocks.length - 1];
  const pPr = last?.node.type.name === "paragraph" ? last.node.attrs.pPr : null;
  return Array.isArray(pPr) && pPr.some((p: { n?: string }) => p?.n === "w:sectPr");
}

export function Toolbar({ editor, format: f, styles, panel, onAddComment, onTogglePanel }: ToolbarProps) {
  useToolbarCss();
  const c = editor.commands;
  const fileInput = useRef<HTMLInputElement>(null);
  // The field's state lives here, so typing survives the re-render of every format change.
  const [link, setLink] = useState<LinkState | null>(null);
  const linkOpen = link !== null;
  const linkBtn = useRef<HTMLButtonElement>(null);
  const linkCard = useRef<HTMLDivElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const [pageSetup, setPageSetup] = useState<PageSetupState | null>(null);
  const pageSetupOpen = pageSetup !== null;
  const pageSetupBtn = useRef<HTMLButtonElement>(null);
  const pageSetupCard = useRef<HTMLDivElement>(null);
  const pageSetupFirst = useRef<HTMLSelectElement>(null);
  const [pictureLayout, setPictureLayout] = useState<PictureLayoutState | null>(null);
  const pictureLayoutOpen = pictureLayout !== null;
  const pictureLayoutBtn = useRef<HTMLButtonElement>(null);
  const pictureLayoutCard = useRef<HTMLDivElement>(null);
  const pictureLayoutFirst = useRef<HTMLButtonElement>(null);
  const readOnly = !editor.view.editable && editor.headerFooter === null;
  const multiSection = pageSetupOpen ? hasMultipleSections(editor) : false;
  const fonts = f.fontFamily && !FONTS.includes(f.fontFamily) ? [f.fontFamily, ...FONTS] : FONTS;
  const sizes = f.fontSizePt && !SIZES.includes(f.fontSizePt) ? [...SIZES, f.fontSizePt].sort((a, b) => a - b) : SIZES;
  const styleList = f.styleId && !styles.some((s) => s.id === f.styleId) ? [...styles, { id: f.styleId, name: f.styleId }] : styles;

  /** Close the field. The document takes the focus back: the button never took it from the field. */
  const closeLink = () => {
    setLink(null);
    editor.focus();
  };
  /** The button toggles the field; it opens with the address of the link the selection is on. */
  const toggleLink = () => {
    if (link) closeLink();
    else {
      setPageSetup(null);
      setPictureLayout(null);
      setLink({ value: f.link ?? "", existing: f.link !== null, error: null });
    }
  };

  /** Close the page setup panel and return focus to the document. */
  const closePageSetup = () => {
    setPageSetup(null);
    editor.focus();
  };
  /** Toggle the page setup panel from the current section's page setup. */
  const togglePageSetup = () => {
    if (pageSetup) closePageSetup();
    else {
      setLink(null);
      setPictureLayout(null);
      setPageSetup(createPageSetupState(editor.pageSetup()));
    }
  };

  /** Close the picture layout panel and return focus to the document. */
  const closePictureLayout = () => {
    setPictureLayout(null);
    editor.focus();
  };
  /** Toggle the picture layout panel from the selected picture's layout. */
  const togglePictureLayout = () => {
    if (pictureLayout) closePictureLayout();
    else if (f.picture) {
      setLink(null);
      setPageSetup(null);
      setPictureLayout(createPictureLayoutState(f.picture));
    }
  };

  useToolbarCard(linkOpen, linkCard, linkBtn, linkInput, true, () => setLink(null));
  useToolbarCard(pageSetupOpen, pageSetupCard, pageSetupBtn, pageSetupFirst, false, () => setPageSetup(null));
  useToolbarCard(pictureLayoutOpen, pictureLayoutCard, pictureLayoutBtn, pictureLayoutFirst, false, () => setPictureLayout(null));

  const onImage = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const img = new Image();
    img.onload = () => {
      const ext = (file.name.split(".").pop() ?? "png").toLowerCase();
      c.image(bytes, ext === "jpg" ? "jpeg" : ext, img.naturalWidth, img.naturalHeight);
    };
    // A data: URL, as for every SVG picture (see picture-url.ts in @essman/editor).
    const reader = new FileReader();
    reader.onload = () => (img.src = reader.result as string);
    reader.readAsDataURL(file);
  };

  return (
    <div className="essman-toolbar" role="toolbar" aria-label="Formatting">
      <div className="grp">
        <Btn title="Undo (Ctrl+Z)" onClick={c.undo} disabled={!f.canUndo}><Icon name="undo" /></Btn>
        <Btn title="Redo (Ctrl+Y)" onClick={c.redo} disabled={!f.canRedo}><Icon name="redo" /></Btn>
      </div>
      <div className="grp">
        <select title="Paragraph style" value={f.styleId ?? ""} onChange={(e) => c.paragraphStyle(e.target.value)} style={{ width: 130 }}>
          {styleList.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <select title="Font" value={f.fontFamily ?? ""} onChange={(e) => c.fontFamily(e.target.value)} style={{ width: 140 }}>
          {fonts.map((name) => (
            <option key={name} value={name} style={{ fontFamily: name }}>{name}</option>
          ))}
        </select>
        <select title="Font size" value={f.fontSizePt ?? ""} onChange={(e) => c.fontSize(parseFloat(e.target.value))} style={{ width: 56 }}>
          {sizes.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
      </div>
      <div className="grp">
        <Btn title="Bold (Ctrl+B)" onClick={c.bold} pressed={f.bold}><b>B</b></Btn>
        <Btn title="Italic (Ctrl+I)" onClick={c.italic} pressed={f.italic}><i>I</i></Btn>
        <Btn title="Underline (Ctrl+U)" onClick={c.underline} pressed={f.underline}><u>U</u></Btn>
        <Btn title="Strikethrough" onClick={c.strike} pressed={f.strike}><s>S</s></Btn>
        <Btn title="Superscript" onClick={c.superscript} pressed={f.superscript}>x²</Btn>
        <Btn title="Subscript" onClick={c.subscript} pressed={f.subscript}>x₂</Btn>
        <input type="color" title="Font color" value={`#${f.color ?? "000000"}`} onChange={(e) => c.color(e.target.value)} />
        <select title="Highlight" value={f.highlight ?? ""} onChange={(e) => c.highlight(e.target.value || null)} style={{ width: 92 }}>
          <option value="">No highlight</option>
          {HIGHLIGHTS.map(([name]) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
        <Btn title="Clear formatting" onClick={c.clearFormatting}><Icon name="clear" /></Btn>
      </div>
      <div className="grp">
        <Btn title="Align left (Ctrl+L)" onClick={() => c.align("left")} pressed={f.align === "left"}><Icon name="alignLeft" /></Btn>
        <Btn title="Center (Ctrl+E)" onClick={() => c.align("center")} pressed={f.align === "center"}><Icon name="alignCenter" /></Btn>
        <Btn title="Align right (Ctrl+R)" onClick={() => c.align("right")} pressed={f.align === "right"}><Icon name="alignRight" /></Btn>
        <Btn title="Justify (Ctrl+J)" onClick={() => c.align("both")} pressed={f.align === "both"}><Icon name="justify" /></Btn>
        <select title="Line spacing" defaultValue="" onChange={(e) => { if (e.target.value) c.lineSpacing(parseFloat(e.target.value)); e.target.value = ""; }} style={{ width: 78 }}>
          <option value="" disabled>Spacing</option>
          {[1, 1.15, 1.5, 2, 2.5, 3].map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>
      </div>
      <div className="grp">
        <Btn title="Bullets" onClick={c.bulletList} pressed={f.list === "bullet"}><Icon name="bullets" /></Btn>
        <Btn title="Numbering" onClick={c.numberedList} pressed={f.list === "number"}>1.</Btn>
        <Btn title="Legal numbering (1., 1.1, 1.1.1)" onClick={c.legalList}>1.1</Btn>
        <Btn title="Decrease indent (Shift+Tab)" onClick={c.outdent}><Icon name="outdent" /></Btn>
        <Btn title="Increase indent (Tab)" onClick={c.indent}><Icon name="indent" /></Btn>
      </div>
      <div className="grp">
        <Btn buttonRef={linkBtn} title="Link" pressed={!!f.link} expanded={linkOpen} onClick={toggleLink}>
          <Icon name="link" />
        </Btn>
        <Btn
          title="Insert table"
          onClick={() => {
            const v = window.prompt("Table size (rows x columns)", "3 x 3");
            const m = v?.match(/(\d+)\s*[x×*,]\s*(\d+)/i);
            if (m) c.table(Math.min(100, +m[1]), Math.min(63, +m[2]));
          }}
        >
          <Icon name="table" />
        </Btn>
        <Btn title="Insert picture" onClick={() => fileInput.current?.click()}><Icon name="image" /></Btn>
        <Btn
          buttonRef={pictureLayoutBtn}
          title="Picture layout"
          expanded={pictureLayoutOpen}
          disabled={readOnly || f.picture === null}
          onClick={togglePictureLayout}
        >
          <Icon name="pictureLayout" />
        </Btn>
        <Btn title="Page break (Ctrl+Enter)" onClick={c.pageBreak}><Icon name="pageBreak" /></Btn>
        <Btn buttonRef={pageSetupBtn} title="Page setup" expanded={pageSetupOpen} disabled={readOnly} onClick={togglePageSetup}>
          <Icon name="pageSetup" />
        </Btn>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/gif"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void onImage(file);
            e.target.value = "";
          }}
        />
      </div>
      <div className="grp">
        <Btn title="Track changes (Ctrl+Shift+E)" onClick={() => c.trackChanges()} pressed={f.trackChanges}>
          <Icon name="trackChanges" />
          <span>Track</span>
        </Btn>
        <Btn title="Previous change" onClick={c.previousChange} disabled={!f.hasTrackedChanges}><Icon name="prevChange" /></Btn>
        <Btn title="Next change" onClick={c.nextChange} disabled={!f.hasTrackedChanges}><Icon name="nextChange" /></Btn>
        <Btn title="Accept change" onClick={() => c.acceptChange()} disabled={!f.onTrackedChange}><Icon name="accept" /></Btn>
        <Btn title="Reject change" onClick={() => c.rejectChange()} disabled={!f.onTrackedChange}><Icon name="reject" /></Btn>
      </div>
      <div className="grp">
        <Btn title="Accept all changes" onClick={c.acceptAllChanges} disabled={!f.hasTrackedChanges}>Accept all</Btn>
        <Btn title="Reject all changes" onClick={c.rejectAllChanges} disabled={!f.hasTrackedChanges}>Reject all</Btn>
      </div>
      {(onAddComment || onTogglePanel) && (
        <div className="grp">
          {onAddComment && (
            <Btn title="Add comment" onClick={onAddComment}>
              <Icon name="commentAdd" />
              <span>Comment</span>
            </Btn>
          )}
          {onTogglePanel && (
            <>
              <Btn title="Comments" onClick={() => onTogglePanel("comments")} pressed={panel === "comments"}>
                <Icon name="comment" />
                <span>{f.commentCount ? `Comments (${f.commentCount})` : "Comments"}</span>
              </Btn>
              <Btn title="Clauses, cross-references and defined terms" onClick={() => onTogglePanel("drafting")} pressed={panel === "drafting"}>
                <Icon name="clauses" />
                <span>Clauses</span>
              </Btn>
            </>
          )}
        </div>
      )}
      {link && (
        <div ref={linkCard} className="essman-toolbar-link">
          <LinkField
            editor={editor}
            value={link.value}
            error={link.error}
            existing={link.existing}
            onChange={(value) => setLink((cur) => cur && { ...cur, value })}
            onError={(message) => setLink((cur) => cur && { ...cur, error: message })}
            onDone={closeLink}
            onCancel={closeLink}
            inputRef={linkInput}
          />
        </div>
      )}
      {pageSetup && (
        <div ref={pageSetupCard} className="essman-toolbar-card">
          <PageSetupPanel
            editor={editor}
            state={pageSetup}
            multiSection={multiSection}
            // A field that loses the focus because the panel closes must not open it again.
            onChange={(next) => setPageSetup((cur) => cur && next)}
            onDone={closePageSetup}
            onCancel={closePageSetup}
            firstFocusRef={pageSetupFirst}
          />
        </div>
      )}
      {pictureLayout && (
        <div ref={pictureLayoutCard} className="essman-toolbar-card">
          <PictureLayoutPanel
            editor={editor}
            state={pictureLayout}
            onChange={(next) => setPictureLayout((cur) => cur && next)}
            onDone={closePictureLayout}
            onCancel={closePictureLayout}
            firstFocusRef={pictureLayoutFirst}
          />
        </div>
      )}
    </div>
  );
}
