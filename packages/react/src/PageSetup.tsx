import { useId, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { PAGE_MARGINS, PAGE_SIZES, type EssmanEditor, type PageSetup } from "@essman/editor";

const PT_PER_IN = 72;
const PRESET_TOLERANCE_PT = 0.5;

export const PAGE_SETUP_REFUSED =
  "Page setup wasn't applied. Each side must be 0.5 to 22 inches, margins must be 0 or more, and at least 1 inch must be left for text.";

export type PaperSizeKey = keyof typeof PAGE_SIZES | "custom";
export type MarginPresetKey = keyof typeof PAGE_MARGINS | "custom";
export type PageSetupScope = "all" | "section";

const PAPER_LABELS: [PaperSizeKey, string][] = [
  ["letter", "Letter"],
  ["legal", "Legal"],
  ["a4", "A4"],
  ["a5", "A5"],
  ["custom", "Custom"],
];

const MARGIN_LABELS: [MarginPresetKey, string][] = [
  ["normal", "Normal"],
  ["narrow", "Narrow"],
  ["moderate", "Moderate"],
  ["wide", "Wide"],
  ["custom", "Custom"],
];

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/** Format points as inches with two decimals. */
export function formatInches(pt: number): string {
  return (pt / PT_PER_IN).toFixed(2);
}

/** Parse a user-entered inch value to points, or null if empty or non-numeric. */
export function parseInches(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || !NUMBER_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n * PT_PER_IN : null;
}

/** Recognise a paper size preset within 0.5 pt, in either orientation. */
export function detectPaperSize(widthPt: number, heightPt: number): PaperSizeKey {
  const short = Math.min(widthPt, heightPt);
  const long = Math.max(widthPt, heightPt);
  for (const [key, preset] of Object.entries(PAGE_SIZES) as [keyof typeof PAGE_SIZES, { widthPt: number; heightPt: number }][]) {
    if (Math.abs(short - preset.widthPt) <= PRESET_TOLERANCE_PT && Math.abs(long - preset.heightPt) <= PRESET_TOLERANCE_PT) {
      return key;
    }
  }
  return "custom";
}

/** Recognise a margin preset within 0.5 pt. */
export function detectMarginPreset(topPt: number, rightPt: number, bottomPt: number, leftPt: number): MarginPresetKey {
  for (const [key, m] of Object.entries(PAGE_MARGINS) as [keyof typeof PAGE_MARGINS, typeof PAGE_MARGINS.normal][]) {
    if (
      Math.abs(topPt - m.marginTopPt) <= PRESET_TOLERANCE_PT &&
      Math.abs(rightPt - m.marginRightPt) <= PRESET_TOLERANCE_PT &&
      Math.abs(bottomPt - m.marginBottomPt) <= PRESET_TOLERANCE_PT &&
      Math.abs(leftPt - m.marginLeftPt) <= PRESET_TOLERANCE_PT
    ) {
      return key;
    }
  }
  return "custom";
}

/** Editable form state for the Page setup panel. */
export interface PageSetupState {
  /** Initial values when the panel opened; untouched fields are never sent. */
  initial: PageSetup;
  orientation: "portrait" | "landscape";
  paperSize: PaperSizeKey;
  marginPreset: MarginPresetKey;
  width: string;
  height: string;
  marginTop: string;
  marginRight: string;
  marginBottom: string;
  marginLeft: string;
  /** Exact points behind the text shown: the sides of the page, and margins from a preset. */
  exact: {
    widthPt?: number;
    heightPt?: number;
    marginTopPt?: number;
    marginRightPt?: number;
    marginBottomPt?: number;
    marginLeftPt?: number;
  };
  /** Which fields the user edited (or set via a preset). */
  dirty: {
    width: boolean;
    height: boolean;
    marginTop: boolean;
    marginRight: boolean;
    marginBottom: boolean;
    marginLeft: boolean;
  };
  scope: PageSetupScope;
  error: string | null;
  invalidField: keyof PageSetupState["dirty"] | null;
}

export function createPageSetupState(initial: PageSetup): PageSetupState {
  return {
    initial,
    orientation: initial.orientation,
    paperSize: detectPaperSize(initial.widthPt, initial.heightPt),
    marginPreset: detectMarginPreset(initial.marginTopPt, initial.marginRightPt, initial.marginBottomPt, initial.marginLeftPt),
    width: formatInches(initial.widthPt),
    height: formatInches(initial.heightPt),
    marginTop: formatInches(initial.marginTopPt),
    marginRight: formatInches(initial.marginRightPt),
    marginBottom: formatInches(initial.marginBottomPt),
    marginLeft: formatInches(initial.marginLeftPt),
    exact: { widthPt: initial.widthPt, heightPt: initial.heightPt },
    dirty: {
      width: false,
      height: false,
      marginTop: false,
      marginRight: false,
      marginBottom: false,
      marginLeft: false,
    },
    scope: "all",
    error: null,
    invalidField: null,
  };
}

/** Rotate margins when turning the page, matching `withPageSetup` in `@essman/docx`. */
function turnTuple<T>(next: "portrait" | "landscape", top: T, right: T, bottom: T, left: T): [T, T, T, T] {
  return next === "landscape" ? [left, top, right, bottom] : [right, bottom, left, top];
}

const stripSign = (s: string, typed: boolean) => (typed ? s : s.replace(/^-/, ""));
/** The text of a side margin that becomes the top or bottom one, where the document's own negative one becomes 0. */
const upright = (s: string, typed: boolean) => (typed ? s : s.replace(/^-.*/, "0.00"));

/** The preset that the margins shown make up. */
function shownMarginPreset(top: string, right: string, bottom: string, left: string): MarginPresetKey {
  const pt = (s: string) => parseInches(s) ?? NaN;
  return detectMarginPreset(pt(top), pt(right), pt(bottom), pt(left));
}

/** Return the next state when the user clicks Portrait or Landscape. */
export function setOrientation(state: PageSetupState, next: "portrait" | "landscape"): PageSetupState {
  if (state.orientation === next) return state;
  if (state.initial.widthPt === state.initial.heightPt) {
    // A square page is not turned, so its margins stay as they are.
    return {
      ...state,
      orientation: next,
      width: state.height,
      height: state.width,
      exact: { ...state.exact, widthPt: state.exact.heightPt, heightPt: state.exact.widthPt },
      dirty: { ...state.dirty, width: state.dirty.height, height: state.dirty.width },
      error: null,
      invalidField: null,
    };
  }
  const [marginTop, marginRight, marginBottom, marginLeft] = turnTuple(
    next,
    stripSign(state.marginTop, state.dirty.marginTop),
    upright(state.marginRight, state.dirty.marginRight),
    stripSign(state.marginBottom, state.dirty.marginBottom),
    upright(state.marginLeft, state.dirty.marginLeft),
  );
  const [mTopExact, mRightExact, mBottomExact, mLeftExact] = turnTuple(
    next,
    state.exact.marginTopPt,
    state.exact.marginRightPt,
    state.exact.marginBottomPt,
    state.exact.marginLeftPt,
  );
  const [mTopDirty, mRightDirty, mBottomDirty, mLeftDirty] = turnTuple(
    next,
    state.dirty.marginTop,
    state.dirty.marginRight,
    state.dirty.marginBottom,
    state.dirty.marginLeft,
  );
  return {
    ...state,
    orientation: next,
    width: state.height,
    height: state.width,
    marginPreset: shownMarginPreset(marginTop, marginRight, marginBottom, marginLeft),
    marginTop,
    marginRight,
    marginBottom,
    marginLeft,
    exact: {
      widthPt: state.exact.heightPt,
      heightPt: state.exact.widthPt,
      marginTopPt: mTopExact,
      marginRightPt: mRightExact,
      marginBottomPt: mBottomExact,
      marginLeftPt: mLeftExact,
    },
    dirty: {
      width: state.dirty.height,
      height: state.dirty.width,
      marginTop: mTopDirty,
      marginRight: mRightDirty,
      marginBottom: mBottomDirty,
      marginLeft: mLeftDirty,
    },
    error: null,
    invalidField: null,
  };
}

/**
 * When both size fields hold valid numbers that imply the other orientation,
 * switch the orientation button and turn the margins while keeping the typed
 * sides as they are.
 */
export function syncOrientationToSize(state: PageSetupState): PageSetupState {
  const w = state.exact.widthPt ?? parseInches(state.width);
  const h = state.exact.heightPt ?? parseInches(state.height);
  if (w === null || h === null || w === h) return state;
  const implied: "portrait" | "landscape" = w > h ? "landscape" : "portrait";
  if (implied === state.orientation) return state;
  const turned = setOrientation(state, implied);
  return {
    ...turned,
    width: state.width,
    height: state.height,
    exact: {
      ...turned.exact,
      widthPt: state.exact.widthPt,
      heightPt: state.exact.heightPt,
    },
    dirty: {
      ...turned.dirty,
      width: state.dirty.width,
      height: state.dirty.height,
    },
  };
}

/** Return the next state when the user chooses a paper size preset. */
export function selectPaperSize(state: PageSetupState, preset: PaperSizeKey): PageSetupState {
  if (preset === "custom") return { ...state, paperSize: "custom", error: null, invalidField: null };
  const p = PAGE_SIZES[preset];
  const widthPt = state.orientation === "landscape" ? p.heightPt : p.widthPt;
  const heightPt = state.orientation === "landscape" ? p.widthPt : p.heightPt;
  return {
    ...state,
    paperSize: preset,
    width: formatInches(widthPt),
    height: formatInches(heightPt),
    exact: { ...state.exact, widthPt, heightPt },
    dirty: { ...state.dirty, width: true, height: true },
    error: null,
    invalidField: null,
  };
}

/** Return the next state when the user chooses a margin preset. */
export function selectMarginPreset(state: PageSetupState, preset: MarginPresetKey): PageSetupState {
  if (preset === "custom") return { ...state, marginPreset: "custom", error: null, invalidField: null };
  const m = PAGE_MARGINS[preset];
  return {
    ...state,
    marginPreset: preset,
    marginTop: formatInches(m.marginTopPt),
    marginRight: formatInches(m.marginRightPt),
    marginBottom: formatInches(m.marginBottomPt),
    marginLeft: formatInches(m.marginLeftPt),
    exact: {
      ...state.exact,
      marginTopPt: m.marginTopPt,
      marginRightPt: m.marginRightPt,
      marginBottomPt: m.marginBottomPt,
      marginLeftPt: m.marginLeftPt,
    },
    dirty: {
      ...state.dirty,
      marginTop: true,
      marginRight: true,
      marginBottom: true,
      marginLeft: true,
    },
    error: null,
    invalidField: null,
  };
}

const CSS = `
.essman-page-setup{display:flex;flex-direction:column;gap:8px;padding:8px;font-size:12px;line-height:1.3;color:#202124}
.essman-page-setup .ps-row{display:flex;flex-direction:column;gap:4px}
.essman-page-setup .ps-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.essman-page-setup label,.essman-page-setup .ps-label{font-size:12px;font-weight:500;color:#202124}
.essman-page-setup select,.essman-page-setup input[type=text]{box-sizing:border-box;width:100%;min-width:0;height:28px;border:1px solid #dadce0;border-radius:4px;padding:0 6px;font:inherit;color:inherit;background:#fff}
.essman-page-setup select:focus-visible,.essman-page-setup input[type=text]:focus-visible,.essman-page-setup button:focus-visible{outline:2px solid #1a73e8;outline-offset:-1px}
.essman-page-setup input[aria-invalid="true"]{border-color:#b3261e}
.essman-page-setup .ps-orient{display:grid;grid-template-columns:1fr 1fr;gap:4px}
.essman-page-setup .ps-orient button{width:100%;border:1px solid #dadce0}
.essman-page-setup .ps-orient button[aria-pressed="true"]{background:#d3e3fd;border-color:#a8c7fa}
.essman-page-setup .ps-stack{display:flex;flex-direction:column;gap:4px}
.essman-page-setup .ps-stack button{width:100%;justify-content:flex-start;border:1px solid #dadce0}
.essman-page-setup .ps-stack button[aria-pressed="true"]{background:#d3e3fd;border-color:#a8c7fa}
.essman-page-setup .ps-check{display:flex;align-items:center;gap:6px;min-height:28px;cursor:pointer}
.essman-page-setup .ps-check input[type=checkbox]{width:16px;height:16px;margin:0}
.essman-page-setup .ps-check input[type=checkbox]:focus-visible{outline:2px solid #1a73e8;outline-offset:2px}
.essman-page-setup .ps-check:has(input:disabled){opacity:.5;cursor:default}
.essman-page-setup select:disabled{opacity:.5;background:#f1f3f4;color:#5f6368}
.essman-page-setup .ps-footer{position:sticky;bottom:-4px;display:flex;flex-direction:column;gap:6px;margin:0 -8px -8px;padding:6px 8px 8px;background:#fff;border-top:1px solid #e8eaed}
.essman-page-setup .ps-actions{display:flex;justify-content:flex-end;gap:6px}
.essman-page-setup .ps-actions button{border:1px solid #dadce0;padding:0 12px}
.essman-page-setup .ps-actions button[type=submit]{background:#1a73e8;border-color:#1a73e8;color:#fff}
.essman-page-setup .ps-actions button[type=submit]:hover{background:#1765cc}
.essman-page-setup .ps-error{margin:0;padding:0 2px;font-size:12px;color:#b3261e}
`;

let cssInjected = false;
export function usePageSetupCss() {
  if (cssInjected || typeof document === "undefined") return;
  const s = document.createElement("style");
  s.textContent = CSS;
  document.head.appendChild(s);
  cssInjected = true;
}

const FIELD_NAMES: Record<keyof PageSetupState["dirty"], string> = {
  width: "Width",
  height: "Height",
  marginTop: "Top",
  marginRight: "Right",
  marginBottom: "Bottom",
  marginLeft: "Left",
};

const EXACT_KEYS: Record<keyof PageSetupState["dirty"], keyof PageSetupState["exact"]> = {
  width: "widthPt",
  height: "heightPt",
  marginTop: "marginTopPt",
  marginRight: "marginRightPt",
  marginBottom: "marginBottomPt",
  marginLeft: "marginLeftPt",
};

export interface PageSetupPanelProps {
  editor: EssmanEditor;
  state: PageSetupState;
  multiSection: boolean;
  onChange: (next: PageSetupState) => void;
  onDone: () => void;
  onCancel: () => void;
  firstFocusRef: RefObject<HTMLSelectElement | null>;
}

/**
 * Toolbar panel for changing page size, orientation and margins through the
 * public API of `@essman/editor`. Internal to `@essman/react`.
 */
export function PageSetupPanel({ editor, state, multiSection, onChange, onDone, onCancel, firstFocusRef }: PageSetupPanelProps) {
  usePageSetupCss();
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;

  const updateDimension = (field: "width" | "height", value: string) => {
    onChange({
      ...state,
      paperSize: "custom",
      [field]: value,
      exact: { ...state.exact, [EXACT_KEYS[field]]: undefined },
      dirty: { ...state.dirty, [field]: true },
      error: null,
      invalidField: null,
    });
  };

  const updateMargin = (field: "marginTop" | "marginRight" | "marginBottom" | "marginLeft", value: string) => {
    onChange({
      ...state,
      marginPreset: "custom",
      [field]: value,
      exact: { ...state.exact, [EXACT_KEYS[field]]: undefined },
      dirty: { ...state.dirty, [field]: true },
      error: null,
      invalidField: null,
    });
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const next = syncOrientationToSize(state);
    if (next !== state) onChange(next);
    const change: Partial<PageSetup> = {};
    if (next.orientation !== next.initial.orientation) {
      change.orientation = next.orientation;
    }

    const fields: (keyof PageSetupState["dirty"])[] = ["width", "height", "marginTop", "marginRight", "marginBottom", "marginLeft"];
    for (const field of fields) {
      // The paper is one setting: with one side typed, the page gets both that are shown.
      const side = field === "width" || field === "height";
      if (side ? !next.dirty.width && !next.dirty.height : !next.dirty[field]) continue;
      const exactKey = EXACT_KEYS[field];
      const exact = next.exact[exactKey];
      if (exact !== undefined) {
        change[exactKey] = exact;
        continue;
      }
      const parsed = parseInches(next[field]);
      if (parsed === null) {
        onChange({
          ...next,
          error: `Enter a valid number in inches for ${FIELD_NAMES[field]}.`,
          invalidField: field,
        });
        return;
      }
      change[exactKey] = parsed;
    }

    if (Object.keys(change).length === 0) {
      onDone();
      return;
    }

    const target = multiSection && next.scope === "section" ? "current" : "all";
    if (editor.setPageSetup(change, target)) onDone();
    else onChange({ ...next, error: PAGE_SETUP_REFUSED, invalidField: null });
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  };

  return (
    <form className="essman-page-setup" aria-label="Page setup" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <div className="ps-row">
        <label htmlFor={id("paper")}>Paper size</label>
        <select
          ref={firstFocusRef}
          id={id("paper")}
          value={state.paperSize}
          onChange={(e) => onChange(selectPaperSize(state, e.target.value as PaperSizeKey))}
        >
          {PAPER_LABELS.map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </select>
      </div>
      <div className="ps-grid">
        <div className="ps-row">
          <label htmlFor={id("width")}>Width (in)</label>
          <input
            id={id("width")}
            type="text"
            inputMode="decimal"
            aria-invalid={state.invalidField === "width" ? true : undefined}
            value={state.width}
            onChange={(e) => updateDimension("width", e.target.value)}
            onBlur={() => onChange(syncOrientationToSize(state))}
          />
        </div>
        <div className="ps-row">
          <label htmlFor={id("height")}>Height (in)</label>
          <input
            id={id("height")}
            type="text"
            inputMode="decimal"
            aria-invalid={state.invalidField === "height" ? true : undefined}
            value={state.height}
            onChange={(e) => updateDimension("height", e.target.value)}
            onBlur={() => onChange(syncOrientationToSize(state))}
          />
        </div>
      </div>
      <div className="ps-row" role="group" aria-label="Orientation">
        <span className="ps-label">Orientation</span>
        <div className="ps-orient">
          <button
            type="button"
            aria-pressed={state.orientation === "portrait"}
            onClick={() => onChange(setOrientation(state, "portrait"))}
          >
            Portrait
          </button>
          <button
            type="button"
            aria-pressed={state.orientation === "landscape"}
            onClick={() => onChange(setOrientation(state, "landscape"))}
          >
            Landscape
          </button>
        </div>
      </div>
      <div className="ps-row">
        <label htmlFor={id("margins")}>Margins</label>
        <select
          id={id("margins")}
          value={state.marginPreset}
          onChange={(e) => onChange(selectMarginPreset(state, e.target.value as MarginPresetKey))}
        >
          {MARGIN_LABELS.map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </select>
      </div>
      <div className="ps-grid">
        <div className="ps-row">
          <label htmlFor={id("top")}>Top (in)</label>
          <input
            id={id("top")}
            type="text"
            inputMode="decimal"
            aria-invalid={state.invalidField === "marginTop" ? true : undefined}
            value={state.marginTop}
            onChange={(e) => updateMargin("marginTop", e.target.value)}
          />
        </div>
        <div className="ps-row">
          <label htmlFor={id("bottom")}>Bottom (in)</label>
          <input
            id={id("bottom")}
            type="text"
            inputMode="decimal"
            aria-invalid={state.invalidField === "marginBottom" ? true : undefined}
            value={state.marginBottom}
            onChange={(e) => updateMargin("marginBottom", e.target.value)}
          />
        </div>
        <div className="ps-row">
          <label htmlFor={id("left")}>Left (in)</label>
          <input
            id={id("left")}
            type="text"
            inputMode="decimal"
            aria-invalid={state.invalidField === "marginLeft" ? true : undefined}
            value={state.marginLeft}
            onChange={(e) => updateMargin("marginLeft", e.target.value)}
          />
        </div>
        <div className="ps-row">
          <label htmlFor={id("right")}>Right (in)</label>
          <input
            id={id("right")}
            type="text"
            inputMode="decimal"
            aria-invalid={state.invalidField === "marginRight" ? true : undefined}
            value={state.marginRight}
            onChange={(e) => updateMargin("marginRight", e.target.value)}
          />
        </div>
      </div>
      {multiSection && (
        <div className="ps-row">
          <label htmlFor={id("scope")}>Apply to</label>
          <select
            id={id("scope")}
            value={state.scope}
            onChange={(e) => onChange({ ...state, scope: e.target.value as PageSetupScope, error: null, invalidField: null })}
          >
            <option value="all">Whole document</option>
            <option value="section">This section</option>
          </select>
        </div>
      )}
      <div className="ps-footer">
        {state.error && <p role="alert" className="ps-error">{state.error}</p>}
        <div className="ps-actions">
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="submit">Apply</button>
        </div>
      </div>
    </form>
  );
}
