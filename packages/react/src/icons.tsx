/** Minimal stroke icons (16×16) so the toolbar does not depend on icon fonts. */
const PATHS: Record<string, string> = {
  undo: "M5 3L2 6l3 3M2 6h7a4 4 0 0 1 0 8H6",
  redo: "M11 3l3 3-3 3M14 6H7a4 4 0 0 0 0 8h3",
  alignLeft: "M2 3h12M2 6.5h8M2 10h12M2 13.5h8",
  alignCenter: "M2 3h12M4 6.5h8M2 10h12M4 13.5h8",
  alignRight: "M2 3h12M6 6.5h8M2 10h12M6 13.5h8",
  justify: "M2 3h12M2 6.5h12M2 10h12M2 13.5h12",
  bullets: "M6 4h8M6 8h8M6 12h8M2.5 4h.5M2.5 8h.5M2.5 12h.5",
  outdent: "M2 3h12M8 6.5h6M8 10h6M2 13.5h12M5.5 6L2.5 8.25l3 2.25",
  indent: "M2 3h12M8 6.5h6M8 10h6M2 13.5h12M2.5 6l3 2.25-3 2.25",
  link: "M7 9a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-1 1M9 7a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1-1",
  table: "M2 2h12v12H2zM2 6h12M2 10h12M6 2v12M10 2v12",
  image: "M2 3h12v10H2zM3 12l3.5-4 2.5 3 2-2 2.5 3M11 5.5h.5",
  pageBreak: "M3 1.5v4h10v-4M3 14.5v-4h10v4M1 8h2M5 8h2M9 8h2M13 8h2",
  clear: "M4 3h8M8 3v4M6.5 13h3M3 14L13 2",
};

export function Icon({ name }: { name: keyof typeof PATHS }) {
  const round = name === "bullets";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={round ? 2 : 1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ display: "block" }}>
      {round ? (
        <>
          <path d="M6 4h8M6 8h8M6 12h8" strokeWidth={1.4} />
          <path d="M2.5 4h.5M2.5 8h.5M2.5 12h.5" strokeWidth={2.2} />
        </>
      ) : (
        <path d={PATHS[name]} />
      )}
    </svg>
  );
}
