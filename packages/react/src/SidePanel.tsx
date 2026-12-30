import { useEffect, useId, useRef, useState } from "react";
import type { EssmanEditor, CommentThread, ClauseInfo, CrossReference, DefinedTerm } from "@essman/editor";

export type SidePanelTab = "comments" | "drafting";

export interface SidePanelProps {
  editor: EssmanEditor;
  tab: SidePanelTab;
  /** Incremented whenever the editor updates so the panel reflects live document state. */
  revision: number;
  /** True when the new-comment composer should open and take focus. */
  composing: boolean;
  onComposingChange: (composing: boolean) => void;
  onTabChange: (tab: SidePanelTab) => void;
  onClose: () => void;
}

const CSS = `
.essman-panel{width:300px;flex:none;display:flex;flex-direction:column;border-left:1px solid #dadce0;background:#f8f9fa;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124;min-height:0}
@media (max-width:719px){.essman-panel{position:absolute;top:0;right:0;bottom:0;width:min(300px,100%);z-index:20;box-shadow:-4px 0 16px rgba(0,0,0,.18)}}
.essman-panel-head{display:flex;align-items:center;gap:4px;padding:6px 8px;border-bottom:1px solid #dadce0;background:#fff}
.essman-panel-tabs{display:flex;gap:4px;flex:1;min-width:0}
.essman-panel-head button{min-height:28px;padding:0 8px;border:1px solid transparent;border-radius:4px;background:transparent;font:inherit;color:inherit;cursor:pointer;white-space:nowrap}
.essman-panel-head button:hover{background:#e8eaed}
.essman-panel-head button[aria-selected="true"]{background:#d3e3fd;border-color:#a8c7fa;font-weight:600}
.essman-panel-head button:focus-visible,.essman-panel-body button:focus-visible,.essman-panel-body textarea:focus-visible,.essman-panel-body input:focus-visible{outline:2px solid #1a73e8;outline-offset:-1px}
.essman-panel-body{flex:1;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:8px}
.essman-card{background:#fff;border:1px solid #dadce0;border-radius:6px;padding:8px;display:flex;flex-direction:column;gap:6px}
.essman-card.active{border-color:#1a73e8;box-shadow:0 0 0 1px #1a73e8}
.essman-card.resolved{opacity:.72}
.essman-card-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;color:#5f6368}
.essman-card-quote{font-size:12px;color:#5f6368;border-left:2px solid #f2b600;padding-left:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.essman-card-text{white-space:pre-wrap;word-break:break-word}
.essman-card-actions{display:flex;flex-wrap:wrap;gap:4px}
.essman-card button,.essman-panel-btn{min-height:28px;padding:0 8px;border:1px solid #dadce0;border-radius:4px;background:#fff;font:12px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124;cursor:pointer;white-space:nowrap}
.essman-card button:hover,.essman-panel-btn:hover{background:#e8eaed}
.essman-card button.primary,.essman-panel-btn.primary{background:#1a73e8;border-color:#1a73e8;color:#fff}
.essman-card button.primary:hover,.essman-panel-btn.primary:hover{background:#1765cc}
.essman-card button:disabled,.essman-panel-btn:disabled{opacity:.45;cursor:default}
.essman-reply{border-top:1px solid #e8eaed;padding-top:6px;display:flex;flex-direction:column;gap:2px}
.essman-panel textarea,.essman-panel input[type=text]{box-sizing:border-box;width:100%;padding:6px 8px;border:1px solid #dadce0;border-radius:4px;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124;background:#fff;resize:vertical}
.essman-sec-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;font-weight:600;color:#5f6368;text-transform:uppercase;letter-spacing:.03em;margin-top:4px}
.essman-list-row{display:flex;align-items:center;gap:4px;background:#fff;border:1px solid #dadce0;border-radius:4px;padding:4px 6px}
.essman-list-jump{flex:1;min-width:0;min-height:28px;border:0!important;background:transparent!important;text-align:left;padding:2px 4px!important;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;font:13px/1.25 system-ui,-apple-system,"Segoe UI",sans-serif;color:#202124}
.essman-list-jump:hover{background:#e8eaed!important;border-radius:4px}
.essman-badge{font-size:12px;padding:1px 6px;border-radius:10px;background:#e8eaed;color:#202124;white-space:nowrap;max-width:120px;overflow:hidden;text-overflow:ellipsis}
.essman-badge.broken{background:#fce8e6;color:#c5221f}
.essman-badge.stale{background:#fef7e0;color:#b06000}
.essman-card:focus-visible{outline:2px solid #1a73e8;outline-offset:1px}
.essman-error{font-size:12px;color:#c5221f}
.essman-empty{font-size:12px;color:#5f6368;padding:8px 4px}
`;

let cssInjected = false;
function usePanelCss() {
  if (cssInjected || typeof document === "undefined") return;
  const s = document.createElement("style");
  s.textContent = CSS;
  document.head.appendChild(s);
  cssInjected = true;
}

export function SidePanel({ editor, tab, revision, composing, onComposingChange, onTabChange, onClose }: SidePanelProps) {
  usePanelCss();
  // Read revision to re-query document state whenever the editor updates.
  void revision;
  const uid = useId();
  const commentsTabId = `${uid}-tab-comments`;
  const draftingTabId = `${uid}-tab-drafting`;
  const panelId = `${uid}-tabpanel`;
  const editable = editor.view.editable;
  const threads = editor.comments();
  const activeId = editor.activeCommentId;

  return (
    <aside className="essman-panel" aria-label={tab === "comments" ? "Comments" : "Clauses and references"}>
      <div className="essman-panel-head">
        <div className="essman-panel-tabs" role="tablist" aria-label="Document panels">
          <button
            id={commentsTabId}
            type="button"
            role="tab"
            aria-selected={tab === "comments"}
            aria-controls={panelId}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onTabChange("comments")}
          >
            Comments{threads.length ? ` (${threads.length})` : ""}
          </button>
          <button
            id={draftingTabId}
            type="button"
            role="tab"
            aria-selected={tab === "drafting"}
            aria-controls={panelId}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onTabChange("drafting")}
          >
            Clauses
          </button>
        </div>
        <button type="button" aria-label="Close panel" title="Close panel" onMouseDown={(e) => e.preventDefault()} onClick={onClose}>×</button>
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={tab === "comments" ? commentsTabId : draftingTabId} className="essman-panel-body">
        {tab === "comments" ? (
          <CommentsTab
            editor={editor}
            threads={threads}
            activeId={activeId}
            editable={editable}
            composing={composing}
            onComposingChange={onComposingChange}
          />
        ) : (
          <DraftingTab
            editor={editor}
            editable={editable}
            clauses={editor.clauses()}
            refs={editor.crossReferences()}
            terms={editor.definedTerms()}
          />
        )}
      </div>
    </aside>
  );
}

function CommentsTab({
  editor,
  threads,
  activeId,
  editable,
  composing,
  onComposingChange,
}: {
  editor: EssmanEditor;
  threads: CommentThread[];
  activeId: string | null;
  editable: boolean;
  composing: boolean;
  onComposingChange: (v: boolean) => void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [replyFor, setReplyFor] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [showResolved, setShowResolved] = useState(true);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (composing) {
      setError(null);
      composerRef.current?.focus();
    }
  }, [composing]);

  const submitNew = () => {
    const text = draft.trim();
    if (!text) return;
    if (editor.addComment(text)) {
      setDraft("");
      setError(null);
      onComposingChange(false);
    } else {
      setError("Could not add a comment at the current selection (for example, inside a locked control or header/footer).");
    }
  };

  const submitReply = (parentId: string) => {
    const text = replyText.trim();
    if (!text) return;
    if (editor.replyToComment(parentId, text)) {
      setReplyText("");
      setReplyFor(null);
    }
  };

  const visible = showResolved ? threads : threads.filter((t) => !t.resolved);
  const resolvedCount = threads.filter((t) => t.resolved).length;

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        {editable && !composing && (
          <button type="button" className="essman-panel-btn primary" onClick={() => onComposingChange(true)}>
            + Add comment
          </button>
        )}
        {resolvedCount > 0 && (
          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, minHeight: 28, fontSize: 12, color: "#5f6368" }}>
            <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
            Show resolved ({resolvedCount})
          </label>
        )}
      </div>

      {composing && editable && (
        <div className="essman-card">
          <div className="essman-card-meta"><span>New comment</span></div>
          <textarea
            ref={composerRef}
            rows={3}
            aria-label="Comment text"
            placeholder="Write a comment…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                submitNew();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onComposingChange(false);
                editor.focus();
              }
            }}
          />
          <div className="essman-card-actions">
            <button type="button" className="primary" disabled={!draft.trim()} onMouseDown={(e) => e.preventDefault()} onClick={submitNew}>Post comment</button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setDraft(""); setError(null); onComposingChange(false); editor.focus(); }}>Cancel</button>
          </div>
          {error && <div className="essman-error" role="alert">{error}</div>}
        </div>
      )}

      {visible.length === 0 && !composing && (
        <div className="essman-empty">No comments yet. Select text and click Comment to add one.</div>
      )}

      {visible.map((t) => (
        <div
          key={t.id}
          tabIndex={0}
          className={`essman-card${t.id === activeId ? " active" : ""}${t.resolved ? " resolved" : ""}`}
          onClick={() => editor.selectComment(t.id)}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              editor.selectComment(t.id);
            }
          }}
        >
          <div className="essman-card-meta">
            <strong>{t.author}</strong>
            <span>{t.resolved ? "Resolved" : t.date ? t.date.slice(0, 10) : ""}</span>
          </div>
          {t.quote && <div className="essman-card-quote">“{t.quote}”</div>}
          <div className="essman-card-text">{t.text}</div>

          {t.replies.map((r) => (
            <div key={r.id} className="essman-reply">
              <div className="essman-card-meta">
                <strong>{r.author}</strong>
                <span>{r.date ? r.date.slice(0, 10) : ""}</span>
              </div>
              <div className="essman-card-text">{r.text}</div>
            </div>
          ))}

          {editable && replyFor === t.id && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }} onClick={(e) => e.stopPropagation()}>
              <textarea
                rows={2}
                aria-label={`Reply to ${t.author}`}
                placeholder="Write a reply…"
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    submitReply(t.id);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setReplyFor(null);
                  }
                }}
              />
              <div className="essman-card-actions">
                <button type="button" className="primary" disabled={!replyText.trim()} onClick={() => submitReply(t.id)}>Reply</button>
                <button type="button" onClick={() => { setReplyFor(null); setReplyText(""); }}>Cancel</button>
              </div>
            </div>
          )}

          {editable && (
            <div className="essman-card-actions" onClick={(e) => e.stopPropagation()}>
              {replyFor !== t.id && (
                <button type="button" onClick={() => { setReplyFor(t.id); setReplyText(""); }}>Reply</button>
              )}
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.resolveComment(t.id)}>
                {t.resolved ? "Reopen" : "Resolve"}
              </button>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.deleteComment(t.id)}>Delete</button>
            </div>
          )}
        </div>
      ))}
    </>
  );
}

function DraftingTab({
  editor,
  editable,
  clauses,
  refs,
  terms,
}: {
  editor: EssmanEditor;
  editable: boolean;
  clauses: ClauseInfo[];
  refs: CrossReference[];
  terms: DefinedTerm[];
}) {
  const staleCount = refs.filter((r) => r.stale).length;

  return (
    <>
      <div className="essman-sec-head">
        <span>Clauses ({clauses.length})</span>
        {editable && (
          <button type="button" className="essman-panel-btn" title="Insert nested sub-clause after cursor" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.commands.insertSubClause()}>
            + Sub-clause
          </button>
        )}
      </div>
      {clauses.length === 0 ? (
        <div className="essman-empty">No numbered clauses or headings found.</div>
      ) : (
        clauses.map((cl) => (
          <div key={cl.pos} className="essman-list-row" style={{ paddingLeft: 6 + Math.min(cl.level, 4) * 10 }}>
            <button
              type="button"
              className="essman-list-jump"
              title={`${cl.number ? `${cl.number} ` : ""}${cl.text}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.goToRange(cl.pos + 1, cl.end - 1)}
            >
              {cl.number && <strong style={{ marginRight: 4 }}>{cl.number}</strong>}
              {cl.text || "(empty)"}
            </button>
            {editable && (
              <>
                <button type="button" className="essman-panel-btn" aria-label={`Move ${cl.number || cl.text} up`} title="Move clause up" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.commands.moveClause(cl.pos, "up")}>↑</button>
                <button type="button" className="essman-panel-btn" aria-label={`Move ${cl.number || cl.text} down`} title="Move clause down" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.commands.moveClause(cl.pos, "down")}>↓</button>
                <button type="button" className="essman-panel-btn" aria-label={`Insert cross-reference to ${cl.number || cl.text}`} title="Insert cross-reference at cursor" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.commands.insertCrossReference(cl.pos, cl.number ? "number" : "text")}>Ref</button>
              </>
            )}
          </div>
        ))
      )}

      <div className="essman-sec-head">
        <span>Cross-references ({refs.length})</span>
        {editable && staleCount > 0 && (
          <button type="button" className="essman-panel-btn primary" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.commands.updateCrossReferences()}>
            Update ({staleCount})
          </button>
        )}
      </div>
      {refs.length === 0 ? (
        <div className="essman-empty">No REF cross-references in this document.</div>
      ) : (
        refs.map((r, i) => (
          <div key={`${r.target}-${r.from}-${i}`} className="essman-list-row">
            <button type="button" className="essman-list-jump" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.goToRange(r.from, r.to)}>
              {r.text || r.target}
            </button>
            <span
              className={`essman-badge${r.broken ? " broken" : r.stale ? " stale" : ""}`}
              title={r.broken ? `Missing bookmark ${r.target}` : r.stale ? `Current target value: ${r.resolved}` : "Up to date"}
            >
              {r.broken ? "Broken" : r.stale ? `→ ${r.resolved}` : "OK"}
            </span>
          </div>
        ))
      )}

      <div className="essman-sec-head">
        <span>Defined terms ({terms.length})</span>
      </div>
      {terms.length === 0 ? (
        <div className="essman-empty">No defined terms detected.</div>
      ) : (
        terms.map((dt) => (
          <div key={dt.term} className="essman-list-row">
            <button type="button" className="essman-list-jump" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.goToRange(dt.defFrom, dt.defTo)}>
              {dt.term}
            </button>
            <span className="essman-badge" title={`${dt.usages.length} usage(s) outside definition`}>
              {dt.usages.length} {dt.usages.length === 1 ? "use" : "uses"}
            </span>
          </div>
        ))
      )}
    </>
  );
}
