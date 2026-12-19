import { describe, it, expect } from "vitest";
import { parseXml } from "@essman/ooxml";
import { anchorPlacement, anchorCss, anchorLeftPt, anchorPageTopPt } from "@essman/model";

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
