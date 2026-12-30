import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties } from "react";
import { EssmanEditor, type EssmanDocument, type CollabOptions, type FormatState, type StyleOption } from "@essman/editor";
import { Toolbar } from "./Toolbar.js";
import { ContextMenu, useContextMenu } from "./ContextMenu.js";
import { SidePanel, type SidePanelTab } from "./SidePanel.js";

export interface EssmanEditorViewProps {
  /** Document to edit. Changing it loads the new document. */
  document?: EssmanDocument;
  /** Real-time collaboration through a Yjs document. Read once, at mount. */
  collab?: CollabOptions;
  editable?: boolean;
  /** Record edits as OOXML tracked changes. Defaults to `w:trackRevisions` in settings.xml; synced when defined. */
  trackChanges?: boolean;
  /** Author name written to newly recorded tracked changes and comments. Default `"Author"`. */
  author?: string;
  /** "print" (paginated, the default) or "web" (one continuous page). Read once, at mount. */
  layout?: "print" | "web";
  /** Called after each pagination pass (page count, headers and footers are current). */
  onLayout?: (editor: EssmanEditor) => void;
  /** Show the built-in toolbar. Default true. */
  toolbar?: boolean;
  /** Show the built-in right-click menu. Default true. */
  contextMenu?: boolean;
  /** Show the built-in Comments & Clauses side panel controls. Default true. */
  sidebar?: boolean;
  onReady?: (editor: EssmanEditor) => void;
  onChange?: (editor: EssmanEditor) => void;
  className?: string;
  style?: CSSProperties;
}

/** A complete Word-like editing surface: toolbar + paged document. */
export const EssmanEditorView = forwardRef<EssmanEditor | null, EssmanEditorViewProps>(function EssmanEditorView(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<EssmanEditor | null>(null);
  const [format, setFormat] = useState<FormatState | null>(null);
  const [styles, setStyles] = useState<StyleOption[]>([]);
  const [panel, setPanel] = useState<SidePanelTab | null>(null);
  const [composingComment, setComposingComment] = useState(false);
  const [revision, setRevision] = useState(0);
  const sidebarEnabled = props.sidebar !== false;
  const menu = useContextMenu(editor, props.contextMenu !== false);
  const callbacks = useRef(props);
  callbacks.current = props;
  const loadedDoc = useRef<EssmanDocument | undefined>(props.document);

  useImperativeHandle(ref, () => editor!, [editor]);

  useEffect(() => {
    const e = new EssmanEditor(host.current!, {
      document: props.document,
      collab: props.collab,
      editable: props.editable,
      trackChanges: props.trackChanges,
      author: props.author,
      layout: props.layout,
      onLayout: (ed) => callbacks.current.onLayout?.(ed),
      onChange: (ed) => {
        setStyles(ed.paragraphStyles());
        callbacks.current.onChange?.(ed);
      },
      onUpdate: (ed) => {
        setFormat(ed.formatState());
        setRevision((n) => n + 1);
      },
    });
    setEditor(e);
    setFormat(e.formatState());
    setStyles(e.paragraphStyles());
    callbacks.current.onReady?.(e);
    return () => e.destroy();
    // The editor is created once; later prop changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!editor || !props.document || props.document === loadedDoc.current) return;
    loadedDoc.current = props.document;
    editor.load(props.document);
    setStyles(editor.paragraphStyles());
  }, [editor, props.document]);

  useEffect(() => {
    if (editor && props.author !== undefined) editor.setAuthor(props.author);
  }, [editor, props.author]);

  const prevTrack = useRef(props.trackChanges);
  useEffect(() => {
    if (!editor || props.trackChanges === undefined) return;
    if (prevTrack.current === props.trackChanges) return;
    prevTrack.current = props.trackChanges;
    editor.setTrackChanges(props.trackChanges);
  }, [editor, props.trackChanges]);

  const openNewComment = () => {
    setPanel("comments");
    setComposingComment(true);
  };
  const togglePanel = (tab: SidePanelTab) => {
    setComposingComment(false);
    setPanel((cur) => (cur === tab ? null : tab));
  };

  return (
    <div className={`essman-react ${props.className ?? ""}`} style={{ display: "flex", flexDirection: "column", minHeight: 0, ...props.style }}>
      {props.toolbar !== false && editor && format && (
        <Toolbar
          editor={editor}
          format={format}
          styles={styles}
          panel={sidebarEnabled ? panel : undefined}
          onAddComment={sidebarEnabled && props.editable !== false && editor.headerFooter === null ? openNewComment : undefined}
          onTogglePanel={sidebarEnabled ? togglePanel : undefined}
        />
      )}
      <div style={{ flex: 1, minHeight: 0, display: "flex", position: "relative" }}>
        <div
          ref={host}
          style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}
          onContextMenu={menu.onContextMenu}
          onKeyDown={menu.onKeyDown}
          onClick={(e) => {
            if (!sidebarEnabled || !editor) return;
            // Do not hijack drag-selections or overwrite the user's caret while editing inside commented text.
            if (!editor.view.state.selection.empty) return;
            const target = (e.target as HTMLElement | null)?.closest?.("[data-comment]") as HTMLElement | null;
            const id = target?.getAttribute("data-comment");
            if (id) {
              setComposingComment(false);
              setPanel("comments");
              editor.selectComment(id, { selectRange: false });
            }
          }}
        />
        {sidebarEnabled && editor && panel && (
          <SidePanel
            editor={editor}
            tab={panel}
            revision={revision}
            composing={composingComment}
            onComposingChange={setComposingComment}
            onTabChange={(t) => { setComposingComment(false); setPanel(t); }}
            onClose={() => { setComposingComment(false); setPanel(null); editor.focus(); }}
          />
        )}
      </div>
      {editor && menu.open && <ContextMenu editor={editor} open={menu.open} onClose={menu.close} />}
    </div>
  );
});
