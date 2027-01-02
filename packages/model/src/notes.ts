/** Footnote and endnote references (w:footnoteReference / w:endnoteReference). */
import { type XElement, attr, isElement } from "@essman/ooxml";

export interface NoteRef {
  kind: "footnote" | "endnote";
  id: string;
  /** w:customMarkFollows: the author typed their own mark after the reference. */
  custom: boolean;
}

/** The note an opaque inline element refers to, if it is a note reference. */
export function noteReference(x: XElement | null | undefined): NoteRef | null {
  if (!isElement(x) || (x.n !== "w:footnoteReference" && x.n !== "w:endnoteReference")) return null;
  const id = attr(x, "w:id");
  if (id === undefined) return null;
  const custom = attr(x, "w:customMarkFollows");
  return { kind: x.n === "w:footnoteReference" ? "footnote" : "endnote", id, custom: custom === "1" || custom === "true" };
}
