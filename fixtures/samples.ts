/**
 * Hand-written .docx fixtures that exercise as much WordprocessingML as
 * possible: multi-level legal numbering, tracked changes, comments,
 * footnotes, fields, bookmarks, merged table cells, images, content
 * controls, section breaks, headers and footers.
 */
import { blankDocx, ROOT_NS_ATTRS, REL_TYPES, escapeText, type OpcPackage } from "@essman/ooxml";

const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const NS = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");

/** A 1x1 transparent PNG. */
export const PNG_1PX = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

const NUMBERING = `${DECL}<w:numbering ${NS}>
<w:abstractNum w:abstractNumId="0" w15:restartNumberingAfterBreak="0"><w:nsid w:val="1A2B3C4D"/><w:multiLevelType w:val="multilevel"/><w:tmpl w:val="0409001F"/>
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading1"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr><w:rPr><w:b/></w:rPr></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr></w:lvl>
<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%3)"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1440" w:hanging="720"/></w:pPr></w:lvl>
<w:lvl w:ilvl="3"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="(%4)"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="2160" w:hanging="720"/></w:pPr></w:lvl>
</w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:nsid w:val="5E6F7A8B"/><w:multiLevelType w:val="hybridMultilevel"/>
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uF0B7"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New" w:hint="default"/></w:rPr></w:lvl>
</w:abstractNum>
<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="singleLevel"/>
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="Schedule %1"/><w:lvlJc w:val="left"/><w:suff w:val="space"/></w:lvl>
</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
<w:num w:numId="4"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>
</w:numbering>`.replace(/\n/g, "");

const p = (inner: string, pPr = "", attrs = "") => `<w:p${attrs}>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const r = (text: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${escapeText(text)}</w:t></w:r>`;
const num = (ilvl: number, numId = 1) => `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`;

const DRAWING = `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" wp14:anchorId="1C2D3E4F" wp14:editId="5A6B7C8D"><wp:extent cx="952500" cy="476250"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="1" name="Picture 1" descr="Firm seal"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="seal.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;

const BODY = [
  p(r("MASTER SERVICES AGREEMENT"), `<w:pStyle w:val="Title"/><w:jc w:val="center"/>`, ` w14:paraId="00000001" w14:textId="77777777" w:rsidR="00A1B2C3" w:rsidRDefault="00A1B2C3"`),
  p(
    `<w:r><w:t xml:space="preserve">This Agreement is made on </w:t></w:r><w:r w:rsidR="00D4E5F6"><w:rPr><w:b/><w:bCs/></w:rPr><w:t>18 December 2026</w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:t xml:space="preserve"> between </w:t></w:r><w:proofErr w:type="spellEnd"/>` +
      r("Acme Legal LLP", `<w:b/><w:color w:val="1F3864" w:themeColor="accent1" w:themeShade="BF"/>`) +
      r(" (the “") + r("Service Provider", `<w:b/><w:i/>`) + r("”) and ") +
      `<w:bookmarkStart w:id="0" w:name="_Ref_Client"/>` + r("Client Pvt. Ltd.", `<w:u w:val="double"/>`) + `<w:bookmarkEnd w:id="0"/>` + r("."),
    `<w:jc w:val="both"/><w:spacing w:before="120" w:after="240" w:line="360" w:lineRule="auto"/>`,
    ` w14:paraId="00000002" w14:textId="77777777"`,
  ),
  p(r("Definitions"), `<w:pStyle w:val="Heading1"/>${num(0)}`),
  p(
    r("“Confidential Information” means ") +
      `<w:ins w:id="101" w:author="Reviewer" w:date="2026-12-01T10:00:00Z"><w:r><w:t xml:space="preserve">all non-public </w:t></w:r></w:ins>` +
      `<w:del w:id="102" w:author="Reviewer" w:date="2026-12-01T10:01:00Z"><w:r><w:rPr><w:i/></w:rPr><w:delText>any</w:delText></w:r></w:del>` +
      r(" information disclosed") +
      `<w:commentRangeStart w:id="0"/>` + r(" by either party", `<w:highlight w:val="yellow"/>`) + `<w:commentRangeEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>` +
      r("."),
    num(1),
  ),
  p(
    r("Services are described at ") +
      `<w:hyperlink r:id="rIdLink1" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>https://example.com/terms</w:t></w:r></w:hyperlink>` +
      r(" and in ") +
      `<w:hyperlink w:anchor="_Ref_Client"><w:r><w:t>clause 1.1</w:t></w:r></w:hyperlink>` +
      r(", subject to ") +
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF _Ref_Client \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Client Pvt. Ltd.</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>` +
      `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>` +
      r("."),
    num(1),
  ),
  p(r("the scope of work;"), num(2)),
  p(r("the fees, including:"), num(2)),
  p(r("fixed fees;"), num(3)),
  p(r("disbursements."), num(3)),
  p(r("Payment"), `<w:pStyle w:val="Heading1"/>${num(0)}`),
  p(
    `<w:r><w:t>Amount:</w:t></w:r><w:r><w:tab/><w:t>INR 5,00,000</w:t></w:r><w:r><w:br/><w:t>Due:</w:t><w:tab/><w:t>30 days</w:t></w:r>` +
      `<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>`,
    `<w:tabs><w:tab w:val="left" w:pos="2880"/></w:tabs><w:ind w:left="720"/>`,
  ),
  p(r("Bullet one"), num(0, 2)),
  p(r("Nested bullet"), num(1, 2)),
  p(r("Restarted list"), num(0, 4)),
  p(r("Unicode: தமிழ் हिन्दी العربية — “quotes” & <angle> ‘apostrophes’", `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Latha"/><w:sz w:val="24"/><w:szCs w:val="24"/>`)),
  p(`<w:fldSimple w:instr=" PAGE   \\* MERGEFORMAT "><w:r><w:t>1</w:t></w:r></w:fldSimple>` + r(" page field and an image: ") + `<w:r>${DRAWING}</w:r>`),
  p(
    r("Inline control: ") +
      `<w:sdt><w:sdtPr><w:alias w:val="Party"/><w:tag w:val="party"/><w:id w:val="-1234"/></w:sdtPr><w:sdtContent><w:r><w:t>Acme</w:t></w:r></w:sdtContent></w:sdt>`,
  ),
  `<w:sdt><w:sdtPr><w:alias w:val="Recitals"/><w:id w:val="5678"/></w:sdtPr><w:sdtContent>${p(r("Block content control text."))}</w:sdtContent></w:sdt>`,
  `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="3120"/><w:gridCol w:w="3120"/><w:gridCol w:w="3120"/></w:tblGrid>` +
    `<w:tr w:rsidR="00112233"><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:tcW w:w="6240" w:type="dxa"/><w:gridSpan w:val="2"/><w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/></w:tcPr>${p(r("Party", "<w:b/>"))}</w:tc><w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/></w:tcPr>${p(r("Signature", "<w:b/>"))}</w:tc></w:tr>` +
    `<w:tr><w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/><w:vMerge w:val="restart"/><w:vAlign w:val="center"/></w:tcPr>${p(r("Acme"))}</w:tc><w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/></w:tcPr>${p(r("Director"))}</w:tc><w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/></w:tcPr>${p("")}</w:tc></w:tr>` +
    `<w:tr><w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/><w:vMerge/></w:tcPr>${p("")}</w:tc><w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/></w:tcPr>${p(r("Secretary"))}<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc>${p(r("nested"))}</w:tc></w:tr></w:tbl>${p("")}</w:tc><w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/><w:tcBorders><w:bottom w:val="double" w:sz="4" w:space="0" w:color="FF0000"/></w:tcBorders></w:tcPr>${p("")}</w:tc></w:tr>` +
    `</w:tbl>`,
  p(r("Section two starts after this paragraph."), `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/></w:sectPr>`),
  p(`<w:r><w:br w:type="page"/></w:r>` + r("Schedule"), `<w:pStyle w:val="Heading2"/>${num(0, 3)}`),
  p(`<w:r><w:rPr><w:caps/><w:smallCaps/><w:strike/><w:vertAlign w:val="superscript"/><w:spacing w:val="20"/><w:vanish/></w:rPr><w:t>formatting soup</w:t></w:r>`, `<w:pBdr><w:top w:val="single" w:sz="8" w:space="1" w:color="auto"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:rPr><w:sz w:val="28"/></w:rPr>`),
  `<w:bookmarkStart w:id="5" w:name="_GoBack"/><w:bookmarkEnd w:id="5"/>`,
  p(`<w:customXml w:uri="urn:x" w:element="party"><w:r><w:t>custom xml text</w:t></w:r></w:customXml>`),
  p(""),
].join("");

const FINAL_SECT = `<w:sectPr w:rsidR="00A1B2C3"><w:headerReference w:type="default" r:id="rIdHdr1"/><w:footerReference w:type="default" r:id="rIdFtr1"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1800" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/><w:titlePg/><w:docGrid w:linePitch="360"/></w:sectPr>`;

export function legalAgreementPackage(): OpcPackage {
  const pkg = blankDocx({ pageSize: "a4" });
  pkg.setText("word/document.xml", `${DECL}<w:document ${NS}><w:body>${BODY}${FINAL_SECT}</w:body></w:document>`);
  pkg.setText("word/numbering.xml", NUMBERING);
  pkg.setText("word/comments.xml", `${DECL}<w:comments ${NS}><w:comment w:id="0" w:author="Reviewer" w:date="2026-12-01T10:02:00Z" w:initials="R"><w:p><w:r><w:t>Should this be mutual?</w:t></w:r></w:p></w:comment></w:comments>`);
  pkg.setText("word/footnotes.xml", `${DECL}<w:footnotes ${NS}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> As amended from time to time.</w:t></w:r></w:p></w:footnote></w:footnotes>`);
  pkg.setText("word/header1.xml", `${DECL}<w:hdr ${NS}><w:p><w:r><w:t>CONFIDENTIAL</w:t></w:r></w:p></w:hdr>`);
  pkg.setText("word/footer1.xml", `${DECL}<w:ftr ${NS}><w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`);
  pkg.setBytes("word/media/image1.png", PNG_1PX);
  for (const [part, ct] of [
    ["word/comments.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"],
    ["word/footnotes.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"],
    ["word/header1.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"],
    ["word/footer1.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"],
  ] as const) pkg.ensureContentType(part, ct);
  const rels = pkg.getText("word/_rels/document.xml.rels")!.replace(
    "</Relationships>",
    `<Relationship Id="rIdLink1" Type="${REL_TYPES.hyperlink}" Target="https://example.com/terms" TargetMode="External"/>` +
      `<Relationship Id="rIdImg1" Type="${REL_TYPES.image}" Target="media/image1.png"/>` +
      `<Relationship Id="rIdCmt" Type="${REL_TYPES.comments}" Target="comments.xml"/>` +
      `<Relationship Id="rIdFn" Type="${REL_TYPES.footnotes}" Target="footnotes.xml"/>` +
      `<Relationship Id="rIdHdr1" Type="${REL_TYPES.header}" Target="header1.xml"/>` +
      `<Relationship Id="rIdFtr1" Type="${REL_TYPES.footer}" Target="footer1.xml"/>` +
      `</Relationships>`,
  );
  pkg.setText("word/_rels/document.xml.rels", rels);
  return pkg;
}

export function legalAgreementDocx(): Uint8Array {
  return legalAgreementPackage().toZip();
}
