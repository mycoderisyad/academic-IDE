"use client";

/** Toolbar of the print view. Hidden on paper. */
export function PrintButton({ title }: { title: string }) {
  return (
    <div className="print-bar">
      <span>{title}</span>
      <button type="button" onClick={() => window.print()}>
        Print or save as PDF
      </button>
      <small>In the print dialog choose “Save as PDF” as the printer.</small>
    </div>
  );
}
