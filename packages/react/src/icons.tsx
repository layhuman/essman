/** Minimal stroke icons (16×16) so the toolbar and the menu do not depend on icon fonts. */
const PATHS = {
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
  pictureLayout: "M2 3h12M2 6h3M11 6h3M2 9h3M11 9h3M2 12.5h12M5.5 5h5v5h-5z",
  pageBreak: "M3 1.5v4h10v-4M3 14.5v-4h10v4M1 8h2M5 8h2M9 8h2M13 8h2",
  pageSetup: "M3 1.5h10v13H3zM5.5 1.5v13M10.5 1.5v13M3 4.5h10M3 11.5h10",
  clear: "M4 3h8M8 3v4M6.5 13h3M3 14L13 2",
  cut: "M4 2.5l4.5 5.3M12 2.5 7.5 7.8M7.5 7.8 5.6 10.7M8.5 7.8l1.9 2.9M6.8 12.5a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0Zm4.6 0a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0Z",
  copy: "M5.5 5.5V3.2c0-.4.3-.7.7-.7h6.6c.4 0 .7.3.7.7v6.6c0 .4-.3.7-.7.7H10.5M3 5.5h6.3c.4 0 .7.3.7.7v6.6c0 .4-.3.7-.7.7H3.7a.7.7 0 0 1-.7-.7V6.2c0-.4.3-.7.7-.7Z",
  paste: "M6 3.5H4.5c-.4 0-.7.3-.7.7v8.6c0 .4.3.7.7.7h7c.4 0 .7-.3.7-.7V4.2c0-.4-.3-.7-.7-.7H10M6 2h4v3H6ZM5.5 8h5M5.5 10.5h5",
  trackChanges: "M3 2h7l3 3v9H3zM9.5 2v3H13M5.5 8.5h5M5.5 11h3.5",
  prevChange: "M10.5 3.5L6 8l4.5 4.5",
  nextChange: "M5.5 3.5L10 8l-4.5 4.5",
  accept: "M3 8.5l3.5 3.5L13 4.5",
  reject: "M4 4l8 8M12 4l-8 8",
  comment: "M2.5 3h11v8H6.5L3.5 13.5V11h-1z",
  commentAdd: "M2.5 3h11v8H6.5L3.5 13.5V11h-1zM8 5v4M6 7h4",
  clauses: "M3 3.5h10M5 7h8M5 10.5h8M3 14h10",
};

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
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
