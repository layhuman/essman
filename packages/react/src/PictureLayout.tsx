import { useId, useRef, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { EssmanEditor, PictureLayout, PictureLayoutChange } from "@essman/editor";
import { usePageSetupCss } from "./PageSetup.js";

export const PICTURE_LAYOUT_REFUSED =
  "Picture layout wasn't changed. Check that the picture is editable and not inside a locked content control.";

type HorizontalAlign = "left" | "center" | "right";
type VerticalAlign = "top" | "center" | "bottom";
type RelativeTarget = "page" | "margin";
type PlacementTarget = "inline" | "behind" | "front";

const PLACEMENT_OPTIONS: [PlacementTarget, string][] = [
  ["inline", "In line with text"],
  ["behind", "Behind text"],
  ["front", "In front of text"],
];

const HORIZONTAL_OPTIONS: [HorizontalAlign, string][] = [
  ["left", "Left"],
  ["center", "Center"],
  ["right", "Right"],
];

const VERTICAL_OPTIONS: [VerticalAlign, string][] = [
  ["top", "Top"],
  ["center", "Middle"],
  ["bottom", "Bottom"],
];

const RELATIVE_OPTIONS: [RelativeTarget, string][] = [
  ["page", "Page"],
  ["margin", "Margins"],
];

/** Editable form state for the Picture layout panel. */
export interface PictureLayoutState {
  /** Initial values when the panel opened; untouched fields are never sent. */
  initial: PictureLayout;
  placement: PictureLayout["placement"];
  horizontalAlign: HorizontalAlign | "current";
  horizontalRel: RelativeTarget;
  verticalAlign: VerticalAlign | "current";
  verticalRel: RelativeTarget;
  pageWide: boolean;
  /** Which groups the user changed. */
  dirty: {
    placement: boolean;
    horizontal: boolean;
    vertical: boolean;
    pageWide: boolean;
  };
  error: string | null;
}

function isAlreadyPageWide(initial: PictureLayout): boolean {
  return (
    initial.pageWide &&
    initial.horizontal?.align === "left" &&
    initial.horizontal.relativeTo === "page"
  );
}

export function createPictureLayoutState(initial: PictureLayout): PictureLayoutState {
  return {
    initial,
    placement: initial.placement,
    horizontalAlign: initial.horizontal?.align ?? "current",
    horizontalRel: initial.horizontal?.relativeTo ?? "page",
    verticalAlign: initial.vertical?.align ?? "current",
    verticalRel: initial.vertical?.relativeTo ?? "page",
    pageWide: isAlreadyPageWide(initial),
    dirty: {
      placement: false,
      horizontal: false,
      vertical: false,
      pageWide: false,
    },
    error: null,
  };
}

/** Build the minimal `PictureLayoutChange` containing only what the user changed. */
export function buildPictureLayoutChange(state: PictureLayoutState): PictureLayoutChange {
  const change: PictureLayoutChange = {};
  if (state.dirty.placement && state.placement !== "wrapped") {
    change.placement = state.placement;
  }
  const isFloating = state.placement === "behind" || state.placement === "front";
  if (isFloating) {
    if (state.dirty.pageWide && state.pageWide) {
      change.pageWide = true;
    } else if (state.dirty.horizontal && state.horizontalAlign !== "current") {
      change.horizontal = { align: state.horizontalAlign, relativeTo: state.horizontalRel };
    }
    if (state.dirty.vertical && state.verticalAlign !== "current") {
      change.vertical = { align: state.verticalAlign, relativeTo: state.verticalRel };
    }
  }
  return change;
}

export interface PictureLayoutPanelProps {
  editor: EssmanEditor;
  state: PictureLayoutState;
  onChange: (next: PictureLayoutState) => void;
  onDone: () => void;
  onCancel: () => void;
  firstFocusRef: RefObject<HTMLButtonElement | null>;
}

/**
 * Toolbar panel for changing a selected picture's placement, alignment and
 * page-wide sizing through the public API of `@essman/editor`. Internal to
 * `@essman/react`.
 */
export function PictureLayoutPanel({ editor, state, onChange, onDone, onCancel, firstFocusRef }: PictureLayoutPanelProps) {
  usePageSetupCss();
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const applyBtnRef = useRef<HTMLButtonElement>(null);

  const isFloating = state.placement === "behind" || state.placement === "front";
  const alreadyPageWide = isAlreadyPageWide(state.initial);
  const pageWideDisabled = !isFloating || alreadyPageWide;
  const hDisabled = !isFloating || state.pageWide;
  const hRelDisabled = hDisabled || state.horizontalAlign === "current";
  const vDisabled = !isFloating;
  const vRelDisabled = vDisabled || state.verticalAlign === "current";

  const showCurrentH = state.initial.horizontal === null;
  const showCurrentV = state.initial.vertical === null;
  const hAlignValue = state.pageWide ? "left" : state.horizontalAlign;
  const hRelValue = state.pageWide ? "page" : state.horizontalRel;

  const setPlacement = (next: PlacementTarget) => {
    onChange({
      ...state,
      placement: next,
      dirty: { ...state.dirty, placement: next !== state.initial.placement },
      error: null,
    });
  };

  const setHorizontalAlign = (value: HorizontalAlign | "current") => {
    const changed =
      value !== "current" &&
      (state.initial.horizontal === null ||
        value !== state.initial.horizontal.align ||
        state.horizontalRel !== state.initial.horizontal.relativeTo);
    onChange({
      ...state,
      horizontalAlign: value,
      dirty: { ...state.dirty, horizontal: changed },
      error: null,
    });
  };

  const setHorizontalRel = (value: RelativeTarget) => {
    const changed =
      state.horizontalAlign !== "current" &&
      (state.initial.horizontal === null ||
        state.horizontalAlign !== state.initial.horizontal.align ||
        value !== state.initial.horizontal.relativeTo);
    onChange({
      ...state,
      horizontalRel: value,
      dirty: { ...state.dirty, horizontal: changed },
      error: null,
    });
  };

  const setVerticalAlign = (value: VerticalAlign | "current") => {
    const changed =
      value !== "current" &&
      (state.initial.vertical === null ||
        value !== state.initial.vertical.align ||
        state.verticalRel !== state.initial.vertical.relativeTo);
    onChange({
      ...state,
      verticalAlign: value,
      dirty: { ...state.dirty, vertical: changed },
      error: null,
    });
  };

  const setVerticalRel = (value: RelativeTarget) => {
    const changed =
      state.verticalAlign !== "current" &&
      (state.initial.vertical === null ||
        state.verticalAlign !== state.initial.vertical.align ||
        value !== state.initial.vertical.relativeTo);
    onChange({
      ...state,
      verticalRel: value,
      dirty: { ...state.dirty, vertical: changed },
      error: null,
    });
  };

  const setPageWide = (checked: boolean) => {
    onChange({
      ...state,
      pageWide: checked,
      dirty: { ...state.dirty, pageWide: checked && !alreadyPageWide },
      error: null,
    });
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const change = buildPictureLayoutChange(state);
    if (Object.keys(change).length === 0) {
      onDone();
      return;
    }
    if (editor.commands.pictureLayout(change)) {
      onDone();
    } else {
      onChange({ ...state, error: PICTURE_LAYOUT_REFUSED });
      // Every editor command moves focus back to the document, even when refused.
      applyBtnRef.current?.focus({ preventScroll: true });
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key === "Enter" && (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      e.currentTarget.requestSubmit();
    }
  };

  return (
    <form className="essman-page-setup essman-picture-layout" aria-label="Picture layout" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <div className="ps-row" role="group" aria-label="Placement">
        <span className="ps-label">Placement</span>
        <div className="ps-stack">
          {PLACEMENT_OPTIONS.map(([key, label], index) => (
            <button
              key={key}
              ref={index === 0 ? firstFocusRef : undefined}
              type="button"
              aria-pressed={state.placement === key}
              onClick={() => setPlacement(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="ps-grid">
        <div className="ps-row">
          <label htmlFor={id("h-align")}>Horizontal</label>
          <select
            id={id("h-align")}
            disabled={hDisabled}
            value={hAlignValue}
            onChange={(e) => setHorizontalAlign(e.target.value as HorizontalAlign | "current")}
          >
            {showCurrentH && <option value="current">Current position</option>}
            {HORIZONTAL_OPTIONS.map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </div>
        <div className="ps-row">
          <label htmlFor={id("h-rel")}>relative to</label>
          <select
            id={id("h-rel")}
            aria-label="Horizontal relative to"
            disabled={hRelDisabled}
            value={hRelValue}
            onChange={(e) => setHorizontalRel(e.target.value as RelativeTarget)}
          >
            {RELATIVE_OPTIONS.map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="ps-grid">
        <div className="ps-row">
          <label htmlFor={id("v-align")}>Vertical</label>
          <select
            id={id("v-align")}
            disabled={vDisabled}
            value={state.verticalAlign}
            onChange={(e) => setVerticalAlign(e.target.value as VerticalAlign | "current")}
          >
            {showCurrentV && <option value="current">Current position</option>}
            {VERTICAL_OPTIONS.map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </div>
        <div className="ps-row">
          <label htmlFor={id("v-rel")}>relative to</label>
          <select
            id={id("v-rel")}
            aria-label="Vertical relative to"
            disabled={vRelDisabled}
            value={state.verticalRel}
            onChange={(e) => setVerticalRel(e.target.value as RelativeTarget)}
          >
            {RELATIVE_OPTIONS.map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </div>
      </div>
      <label className="ps-check">
        <input
          type="checkbox"
          disabled={pageWideDisabled}
          checked={state.pageWide}
          onChange={(e) => setPageWide(e.target.checked)}
        />
        <span>As wide as the page</span>
      </label>
      <div className="ps-footer">
        {state.error && <p role="alert" className="ps-error">{state.error}</p>}
        <div className="ps-actions">
          <button type="button" onClick={onCancel}>Cancel</button>
          <button ref={applyBtnRef} type="submit">Apply</button>
        </div>
      </div>
    </form>
  );
}
