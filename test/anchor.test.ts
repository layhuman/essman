import { describe, it, expect } from "vitest";
import { parseXml, attr, child, clone, elements, ptToEmu, textContent, type XElement } from "@essman/ooxml";
import { anchorPlacement, anchorCss, anchorLeftPt, anchorPageTopPt, pictureLayout, withPictureLayout } from "@essman/model";

const WP = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
const anchor = (inner: string, behind = false) =>
  parseXml(`<wp:anchor ${WP} distT="0" distB="12700" distL="25400" distR="38100" behindDoc="${behind ? 1 : 0}">${inner}<wp:extent cx="1270000" cy="635000"/></wp:anchor>`).root;
const frame = { contentWidthPt: 468, marginLeftPt: 72, pageWidthPt: 612 };

describe("floating picture placement", () => {
  it("reads positions, wrapping and distances", () => {
    const p = anchorPlacement(anchor(`<wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>127000</wp:posOffset></wp:positionV><wp:wrapTight wrapText="left"/>`))!;
    expect(p.wrap).toBe("square");
    expect(p.wrapText).toBe("left");
    expect(p.h).toEqual({ relativeFrom: "margin", align: "center" });
    expect(p.v).toEqual({ relativeFrom: "paragraph", offsetPt: 10 });
    expect(p.dist).toEqual({ t: 0, b: 1, l: 2, r: 3 });
    expect([p.widthPt, p.heightPt]).toEqual([100, 50]);
  });

  it("returns null for inline pictures", () => {
    expect(anchorPlacement(parseXml(`<wp:inline ${WP}><wp:extent cx="1" cy="1"/></wp:inline>`).root)).toBeNull();
  });

  it("resolves horizontal positions against column, page and margins", () => {
    const at = (h: string) => anchorLeftPt(anchorPlacement(anchor(h))!, frame);
    expect(at(`<wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH>`)).toBe(368);
    expect(at(`<wp:positionH relativeFrom="column"><wp:align>center</wp:align></wp:positionH>`)).toBe(184);
    expect(at(`<wp:positionH relativeFrom="page"><wp:posOffset>1270000</wp:posOffset></wp:positionH>`)).toBe(28);
    expect(at(`<wp:positionH relativeFrom="page"><wp:align>right</wp:align></wp:positionH>`)).toBe(440);
    expect(at(`<wp:positionH relativeFrom="leftMargin"><wp:align>left</wp:align></wp:positionH>`)).toBe(-72);
  });

  it("maps wrapping to float, block or absolute boxes", () => {
    const sq = anchorCss(anchorPlacement(anchor(`<wp:positionH relativeFrom="column"><wp:posOffset>3810000</wp:posOffset></wp:positionH><wp:wrapSquare wrapText="bothSides"/>`))!, frame);
    expect(sq.className).toBe("essman-anchor-float");
    expect(sq.css.float).toBe("right"); // 300pt in: closer to the right edge
    expect(sq.css["margin-right"]).toBe("68pt");
    const tb = anchorCss(anchorPlacement(anchor(`<wp:wrapTopAndBottom/>`))!, frame);
    expect(tb.className).toBe("essman-anchor-block");
    const behind = anchorCss(anchorPlacement(anchor(`<wp:positionV relativeFrom="paragraph"><wp:posOffset>254000</wp:posOffset></wp:positionV><wp:wrapNone/>`, true))!, frame);
    expect(behind.className).toBe("essman-anchor-abs");
    expect(behind.css["z-index"]).toBe("-1");
    expect(behind.css.top).toBe("20pt");
  });

  it("resolves vertical positions against the page and margins", () => {
    const page = { heightPt: 792, marginTopPt: 72, marginBottomPt: 90 };
    const at = (v: string) => anchorPageTopPt(anchorPlacement(anchor(v))!, page); // the picture is 50pt tall
    expect(at(`<wp:positionV relativeFrom="page"><wp:posOffset>127000</wp:posOffset></wp:positionV>`)).toBe(10);
    expect(at(`<wp:positionV relativeFrom="page"><wp:align>bottom</wp:align></wp:positionV>`)).toBe(742);
    expect(at(`<wp:positionV relativeFrom="margin"><wp:align>top</wp:align></wp:positionV>`)).toBe(72);
    expect(at(`<wp:positionV relativeFrom="margin"><wp:align>center</wp:align></wp:positionV>`)).toBe(72 + (630 - 50) / 2);
    expect(at(`<wp:positionV relativeFrom="bottomMargin"><wp:posOffset>0</wp:posOffset></wp:positionV>`)).toBe(702);
    expect(at(`<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>`)).toBeNull();
  });
});

describe("pictureLayout and withPictureLayout", () => {
  const NS =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
    'xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
    'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"';

  const picGraphic = (cx = 2540000, cy = 1270000) =>
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="img.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rId5"/><a:srcRect l="1000" r="2000"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic>`;

  const inlineDrawing = (extraAttrs = "", cx = 2540000, cy = 1270000, extraKids = "") =>
    parseXml(
      `<w:drawing ${NS}><wp:inline distT="12700" distB="25400" distL="38100" distR="50800" ${extraAttrs}>` +
        `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="1" t="2" r="3" b="4"/>` +
        `<wp:docPr id="7" name="Picture 7" descr="Sample alt text"/>` +
        `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
        `${picGraphic(cx, cy)}${extraKids}</wp:inline></w:drawing>`,
    ).root;

  const anchorDrawing = (o: {
    behind?: boolean;
    wrap?: string;
    hFrom?: string;
    h?: string;
    vFrom?: string;
    v?: string;
    cx?: number;
    cy?: number;
    simplePos?: string;
    attrs?: string;
    extraKids?: string;
  } = {}) => {
    const cx = o.cx ?? 2540000;
    const cy = o.cy ?? 1270000;
    return parseXml(
      `<w:drawing ${NS}><wp:anchor distT="10" distB="20" distL="30" distR="40" simplePos="${o.simplePos ?? "0"}" relativeHeight="99" behindDoc="${o.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1" ${o.attrs ?? ""}>` +
        `<wp:simplePos x="0" y="0"/>` +
        `<wp:positionH relativeFrom="${o.hFrom ?? "column"}">${o.h ?? "<wp:posOffset>0</wp:posOffset>"}</wp:positionH>` +
        `<wp:positionV relativeFrom="${o.vFrom ?? "paragraph"}">${o.v ?? "<wp:posOffset>0</wp:posOffset>"}</wp:positionV>` +
        `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
        `${o.wrap ?? "<wp:wrapNone/>"}` +
        `<wp:docPr id="9" name="Picture 9" descr="Float alt"/>` +
        `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
        `${picGraphic(cx, cy)}${o.extraKids ?? ""}</wp:anchor></w:drawing>`,
    ).root;
  };

  const childNames = (e: XElement) => elements(e).map((c) => c.n);

  it("reads inline, behind, front, wrapped, alignments, column-as-margin, and pageWide", () => {
    expect(pictureLayout(inlineDrawing(), frame)).toEqual({
      placement: "inline",
      horizontal: null,
      vertical: null,
      pageWide: false,
    });

    const behind = anchorDrawing({
      behind: true,
      hFrom: "column",
      h: "<wp:align>center</wp:align>",
      vFrom: "page",
      v: "<wp:align>top</wp:align>",
      cx: ptToEmu(612.4),
    });
    expect(pictureLayout(behind, frame)).toEqual({
      placement: "behind",
      horizontal: { align: "center", relativeTo: "margin" },
      vertical: { align: "top", relativeTo: "page" },
      pageWide: true,
    });

    const offset = anchorDrawing({
      behind: false,
      hFrom: "margin",
      h: "<wp:posOffset>127000</wp:posOffset>",
      vFrom: "paragraph",
      v: "<wp:align>top</wp:align>",
      cx: ptToEmu(610),
    });
    expect(pictureLayout(offset, frame)).toEqual({
      placement: "front",
      horizontal: null,
      vertical: null,
      pageWide: false,
    });

    const wrapped = anchorDrawing({ wrap: '<wp:wrapSquare wrapText="bothSides"/>' });
    expect(pictureLayout(wrapped, frame)!.placement).toBe("wrapped");
  });

  it("returns null for non-plain drawings (shape, group, VML, multiple children)", () => {
    const shape = parseXml(
      `<w:drawing ${NS}><wp:anchor behindDoc="0"><wp:extent cx="1" cy="1"/><wp:wrapNone/>` +
        `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp/></a:graphicData></a:graphic>` +
        `</wp:anchor></w:drawing>`,
    ).root;
    const group = parseXml(
      `<w:drawing ${NS}><wp:inline><wp:extent cx="1" cy="1"/>` +
        `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"><wpg:wgp/></a:graphicData></a:graphic>` +
        `</wp:inline></w:drawing>`,
    ).root;
    const vml = parseXml(`<w:pict ${NS}/>`).root;
    const twoBoxes = parseXml(
      `<w:drawing ${NS}><wp:inline><a:graphic><a:graphicData><pic:pic/></a:graphicData></a:graphic></wp:inline>` +
        `<wp:inline><a:graphic><a:graphicData><pic:pic/></a:graphicData></a:graphic></wp:inline></w:drawing>`,
    ).root;

    for (const d of [shape, group, vml, twoBoxes]) {
      expect(pictureLayout(d, frame)).toBeNull();
      expect(withPictureLayout(d, { placement: "behind" }, frame)).toBeNull();
    }
  });

  it("converts inline to anchor with exact attributes and child order, without mutating input", () => {
    const orig = inlineDrawing('wp14:anchorId="ABCD1234" wp14:editId="EF567890"');
    const snap = clone(orig);
    const out = withPictureLayout(orig, { placement: "behind" }, frame)!;
    expect(orig).toEqual(snap);
    const anchor = elements(out)[0];
    expect(anchor.n).toBe("wp:anchor");
    expect(anchor.a).toMatchObject({
      distT: "12700",
      distB: "25400",
      distL: "38100",
      distR: "50800",
      simplePos: "0",
      relativeHeight: "251658240",
      behindDoc: "1",
      locked: "0",
      layoutInCell: "1",
      allowOverlap: "1",
      "wp14:anchorId": "ABCD1234",
      "wp14:editId": "EF567890",
    });
    expect(childNames(anchor)).toEqual([
      "wp:simplePos",
      "wp:positionH",
      "wp:positionV",
      "wp:extent",
      "wp:effectExtent",
      "wp:wrapNone",
      "wp:docPr",
      "wp:cNvGraphicFramePr",
      "a:graphic",
    ]);
    expect(attr(child(anchor, "wp:positionH"), "relativeFrom")).toBe("column");
    expect(textContent(child(child(anchor, "wp:positionH"), "wp:posOffset")!)).toBe("0");
    expect(attr(child(anchor, "wp:positionV"), "relativeFrom")).toBe("paragraph");
    expect(textContent(child(child(anchor, "wp:positionV"), "wp:posOffset")!)).toBe("0");
    const origInline = elements(orig)[0];
    for (const part of ["wp:docPr", "wp:cNvGraphicFramePr", "a:graphic"]) {
      expect(child(anchor, part)).toEqual(child(origInline, part));
    }
  });

  it("switches floating/wrapped to behind or front in place, keeping relativeHeight and unknown children", () => {
    const orig = anchorDrawing({
      behind: false,
      wrap: '<wp:wrapTight wrapText="bothSides"/>',
      attrs: 'wp14:anchorId="11111111"',
      extraKids: '<wp14:extraThing foo="bar"/>',
    });
    const out = withPictureLayout(orig, { placement: "behind" }, frame)!;
    const anchor = elements(out)[0];
    expect(attr(anchor, "behindDoc")).toBe("1");
    expect(attr(anchor, "relativeHeight")).toBe("99");
    expect(attr(anchor, "wp14:anchorId")).toBe("11111111");
    expect(childNames(anchor)).toEqual([
      "wp:simplePos",
      "wp:positionH",
      "wp:positionV",
      "wp:extent",
      "wp:effectExtent",
      "wp:wrapNone",
      "wp:docPr",
      "wp:cNvGraphicFramePr",
      "a:graphic",
      "wp14:extraThing",
    ]);
  });

  it("converts floating to inline keeping dist and wp14 ids and shrinking wider pictures to contentWidthPt", () => {
    const orig = anchorDrawing({
      cx: ptToEmu(612),
      cy: ptToEmu(306),
      attrs: 'wp14:anchorId="22222222" wp14:editId="33333333"',
      extraKids: "<wp14:sizeRelH/><wp14:sizeRelV/>",
    });
    const out = withPictureLayout(orig, { placement: "inline" }, frame)!;
    const inline = elements(out)[0];
    expect(inline.n).toBe("wp:inline");
    expect(inline.a).toEqual({
      distT: "10",
      distB: "20",
      distL: "30",
      distR: "40",
      "wp14:anchorId": "22222222",
      "wp14:editId": "33333333",
    });
    expect(childNames(inline)).toEqual([
      "wp:extent",
      "wp:effectExtent",
      "wp:docPr",
      "wp:cNvGraphicFramePr",
      "a:graphic",
    ]);
    const ext = child(inline, "wp:extent")!;
    expect(attr(ext, "cx")).toBe(String(ptToEmu(468)));
    expect(attr(ext, "cy")).toBe(String(ptToEmu(234)));
    const aExt = child(child(child(child(child(child(inline, "a:graphic"), "a:graphicData"), "pic:pic"), "pic:spPr"), "a:xfrm"), "a:ext")!;
    expect(attr(aExt, "cx")).toBe(String(ptToEmu(468)));
    expect(attr(aExt, "cy")).toBe(String(ptToEmu(234)));

    // Without a new size, wp:docPr, wp:cNvGraphicFramePr and the whole a:graphic stay identical.
    const sameSize = anchorDrawing({ cx: ptToEmu(200), cy: ptToEmu(100) });
    const sameOut = withPictureLayout(sameSize, { placement: "inline" }, frame)!;
    const origAnchor = elements(sameSize)[0];
    const sameInline = elements(sameOut)[0];
    for (const part of ["wp:docPr", "wp:cNvGraphicFramePr", "a:graphic"]) {
      expect(child(sameInline, part)).toEqual(child(origAnchor, part));
    }
  });

  it("keeps xmlns and xmlns:* declarations when converting floating to inline", () => {
    const orig = anchorDrawing({
      attrs:
        'xmlns="http://example.com/default" ' +
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
        'xmlns:custom="http://example.com/custom" ' +
        'wp14:anchorId="44444444"',
    });
    const out = withPictureLayout(orig, { placement: "inline" }, frame)!;
    const inline = elements(out)[0];
    expect(inline.a).toMatchObject({
      distT: "10",
      distB: "20",
      distL: "30",
      distR: "40",
      xmlns: "http://example.com/default",
      "xmlns:a": "http://schemas.openxmlformats.org/drawingml/2006/main",
      "xmlns:pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
      "xmlns:custom": "http://example.com/custom",
      "wp14:anchorId": "44444444",
    });
  });

  it("unwraps mc:AlternateContent positions and inserts missing positions in schema order", () => {
    const mcNS = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
    const mcH =
      `<mc:AlternateContent ${mcNS}>` +
      `<mc:Choice Requires="wp14"><wp:positionH relativeFrom="page"><wp14:pctPosHOffset>10000</wp14:pctPosHOffset></wp:positionH></mc:Choice>` +
      `<mc:Fallback><wp:positionH relativeFrom="page"><wp:posOffset>777240</wp:posOffset></wp:positionH></mc:Fallback>` +
      `</mc:AlternateContent>`;
    const mcV =
      `<mc:AlternateContent ${mcNS}>` +
      `<mc:Choice Requires="wp14"><wp:positionV relativeFrom="page"><wp14:pctPosVOffset>20000</wp14:pctPosVOffset></wp:positionV></mc:Choice>` +
      `<mc:Fallback><wp:positionV relativeFrom="page"><wp:posOffset>999999</wp:posOffset></wp:positionV></mc:Fallback>` +
      `</mc:AlternateContent>`;
    const wrapped = parseXml(
      `<w:drawing ${NS} ${mcNS}><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">` +
        `<wp:simplePos x="0" y="0"/>${mcH}${mcV}` +
        `<wp:extent cx="${ptToEmu(200)}" cy="${ptToEmu(100)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
        `<wp:wrapNone/><wp:docPr id="1" name="P"/><wp:cNvGraphicFramePr/>${picGraphic(ptToEmu(200), ptToEmu(100))}` +
        `</wp:anchor></w:drawing>`,
    ).root;

    // H alone: replaces mc:AlternateContent for H, keeps V wrapped.
    const hOut = withPictureLayout(wrapped, { horizontal: { align: "right", relativeTo: "margin" } }, frame)!;
    const hAnchor = elements(hOut)[0];
    expect(childNames(hAnchor).slice(0, 4)).toEqual(["wp:simplePos", "wp:positionH", "mc:AlternateContent", "wp:extent"]);
    expect(attr(child(hAnchor, "wp:positionH"), "relativeFrom")).toBe("margin");
    expect(textContent(child(child(hAnchor, "wp:positionH"), "wp:align")!)).toBe("right");

    // V alone: replaces mc:AlternateContent for V, keeps H wrapped.
    const vOut = withPictureLayout(wrapped, { vertical: { align: "center", relativeTo: "page" } }, frame)!;
    const vAnchor = elements(vOut)[0];
    expect(childNames(vAnchor).slice(0, 4)).toEqual(["wp:simplePos", "mc:AlternateContent", "wp:positionV", "wp:extent"]);
    expect(attr(child(vAnchor, "wp:positionV"), "relativeFrom")).toBe("page");
    expect(textContent(child(child(vAnchor, "wp:positionV"), "wp:align")!)).toBe("center");

    // pageWide: replaces H with left-of-page, keeps V wrapped.
    const pwOut = withPictureLayout(wrapped, { pageWide: true }, frame)!;
    const pwAnchor = elements(pwOut)[0];
    expect(childNames(pwAnchor).slice(0, 4)).toEqual(["wp:simplePos", "wp:positionH", "mc:AlternateContent", "wp:extent"]);
    expect(attr(child(pwAnchor, "wp:positionH"), "relativeFrom")).toBe("page");
    expect(textContent(child(child(pwAnchor, "wp:positionH"), "wp:align")!)).toBe("left");
    expect(attr(child(pwAnchor, "wp:extent"), "cx")).toBe(String(ptToEmu(frame.pageWidthPt)));

    // Missing H and V: inserted after wp:simplePos, H before V.
    const missing = parseXml(
      `<w:drawing ${NS}><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="true" relativeHeight="1" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">` +
        `<wp:simplePos x="0" y="0"/>` +
        `<wp:extent cx="${ptToEmu(200)}" cy="${ptToEmu(100)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
        `<wp:wrapNone/><wp:docPr id="1" name="P"/><wp:cNvGraphicFramePr/>${picGraphic(ptToEmu(200), ptToEmu(100))}` +
        `</wp:anchor></w:drawing>`,
    ).root;
    const insOut = withPictureLayout(
      missing,
      { vertical: { align: "top", relativeTo: "page" }, horizontal: { align: "left", relativeTo: "margin" } },
      frame,
    )!;
    const insAnchor = elements(insOut)[0];
    expect(attr(insAnchor, "simplePos")).toBe("0");
    expect(childNames(insAnchor).slice(0, 4)).toEqual(["wp:simplePos", "wp:positionH", "wp:positionV", "wp:extent"]);
  });

  it("refuses pageWide when wp:extent is missing or not positive, and clears simplePos=\"true\"", () => {
    const noExtent = parseXml(
      `<w:drawing ${NS}><wp:anchor behindDoc="0"><wp:simplePos x="0" y="0"/>` +
        `<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>` +
        `<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>` +
        `<wp:wrapNone/>${picGraphic()}</wp:anchor></w:drawing>`,
    ).root;
    expect(withPictureLayout(noExtent, { pageWide: true }, frame)).toBeNull();
    expect(withPictureLayout(anchorDrawing({ cx: 0, cy: 100 }), { pageWide: true }, frame)).toBeNull();
    expect(withPictureLayout(anchorDrawing({ cx: -5, cy: 100 }), { pageWide: true }, frame)).toBeNull();

    const trueSp = anchorDrawing({ simplePos: "true" });
    const cleared = withPictureLayout(trueSp, { horizontal: { align: "center", relativeTo: "page" } }, frame)!;
    expect(attr(elements(cleared)[0], "simplePos")).toBe("0");
  });

  it("updates alignment, clears simplePos=1, handles pageWide scaling and overrides horizontal", () => {
    const orig = anchorDrawing({
      simplePos: "1",
      extraKids: "<wp14:sizeRelH/><wp14:sizeRelV/>",
      cx: ptToEmu(200),
      cy: ptToEmu(100),
    });
    const out = withPictureLayout(
      orig,
      {
        horizontal: { align: "right", relativeTo: "margin" },
        vertical: { align: "top", relativeTo: "page" },
        pageWide: true,
      },
      frame,
    )!;
    const anchor = elements(out)[0];
    expect(attr(anchor, "simplePos")).toBe("0");
    expect(child(anchor, "wp14:sizeRelH")).toBeUndefined();
    expect(child(anchor, "wp14:sizeRelV")).toBeUndefined();
    expect(pictureLayout(out, frame)).toEqual({
      placement: "front",
      horizontal: { align: "left", relativeTo: "page" },
      vertical: { align: "top", relativeTo: "page" },
      pageWide: true,
    });
    const ext = child(anchor, "wp:extent")!;
    expect(attr(ext, "cx")).toBe(String(ptToEmu(612)));
    expect(attr(ext, "cy")).toBe(String(ptToEmu(306)));
    // Changing only vertical leaves horizontal untouched.
    const out2 = withPictureLayout(out, { vertical: { align: "bottom", relativeTo: "margin" } }, frame)!;
    expect(pictureLayout(out2, frame)!.horizontal).toEqual({ align: "left", relativeTo: "page" });
    expect(pictureLayout(out2, frame)!.vertical).toEqual({ align: "bottom", relativeTo: "margin" });
  });

  it("refuses position/pageWide on inline or wrapped pictures and invalid runtime values", () => {
    const inl = inlineDrawing();
    const wrap = anchorDrawing({ wrap: '<wp:wrapSquare wrapText="bothSides"/>' });
    const flt = anchorDrawing();

    expect(withPictureLayout(inl, { horizontal: { align: "center", relativeTo: "page" } }, frame)).toBeNull();
    expect(withPictureLayout(inl, { vertical: { align: "top", relativeTo: "page" } }, frame)).toBeNull();
    expect(withPictureLayout(inl, { pageWide: true }, frame)).toBeNull();
    expect(withPictureLayout(wrap, { horizontal: { align: "left", relativeTo: "page" } }, frame)).toBeNull();
    expect(withPictureLayout(flt, { placement: "inline", pageWide: true }, frame)).toBeNull();
    expect(withPictureLayout(flt, { placement: "wrapped" as any }, frame)).toBeNull();
    expect(withPictureLayout(flt, { horizontal: { align: "middle" as any, relativeTo: "page" } }, frame)).toBeNull();
    expect(withPictureLayout(flt, { vertical: { align: "left" as any, relativeTo: "page" } }, frame)).toBeNull();
    expect(withPictureLayout(flt, { pageWide: false as any }, frame)).toBeNull();
  });
});
