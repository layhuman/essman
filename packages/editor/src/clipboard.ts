/**
 * The clipboard serializer both views (body, header/footer) share: serializing
 * for the clipboard runs `withClipboardData`, so the copied HTML carries the
 * raw OOXML attributes (`data-essman`) and a paste is lossless — a run's or
 * paragraph's formatting and a link whose target is not live survive.
 */
import { DOMSerializer, Fragment } from "prosemirror-model";
import { schema, withClipboardData } from "@essman/model";

export function clipboardSerializer(): DOMSerializer {
  const base = DOMSerializer.fromSchema(schema);
  return new (class extends DOMSerializer {
    override serializeFragment(fragment: Fragment, options?: { document?: Document }, target?: HTMLElement | DocumentFragment) {
      return withClipboardData(() => super.serializeFragment(fragment, options, target));
    }
  })(base.nodes, base.marks);
}
