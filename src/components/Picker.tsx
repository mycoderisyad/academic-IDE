"use client";

import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export interface PickerOption<T extends string> {
  id: T;
  label: string;
  /** One line under the label, saying what the choice does. */
  hint?: string;
}

/**
 * A compact dropdown for the message box: the button shows the current
 * choice, the menu lists every choice with what it does. The menu opens
 * above the nearest positioned ancestor and takes its width, so it never
 * leaves a narrow side panel.
 */
export function Picker<T extends string>(props: {
  /** What is being chosen, for the tooltip and screen readers: "Agent", "Mode". */
  label: string;
  value: T;
  options: PickerOption<T>[];
  onChange: (id: T) => void;
  icon?: ReactNode;
  disabled?: boolean;
}) {
  const { options, value } = props;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const current = options.find((o) => o.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    // Start on the current choice, so the arrow keys move from there.
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as globalThis.Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) root.current?.querySelector("button")?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      return close();
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };

  return (
    <div ref={root}>
      <button
        type="button"
        disabled={props.disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${props.label}: ${current.label}`}
        title={current.hint ? `${props.label}: ${current.label}. ${current.hint}` : `${props.label}: ${current.label}`}
        className={`flex h-6 items-center gap-1 rounded px-1.5 text-xs text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-40 ${
          open ? "bg-neutral-100 text-neutral-900" : ""
        }`}
      >
        {props.icon}
        <span className="whitespace-nowrap">{current.label}</span>
        <ChevronDown size={12} aria-hidden className="text-neutral-500" />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={props.label}
          onKeyDown={onKeyDown}
          className="absolute inset-x-2 bottom-full z-30 mb-1 rounded-md border border-neutral-300 bg-white py-1 shadow-[0_4px_16px_rgba(0,0,0,0.12)]"
        >
          <p className="px-2.5 pb-1 pt-0.5 text-[11px] font-medium text-neutral-500">{props.label}</p>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="menuitemradio"
              aria-checked={o.id === value}
              onClick={() => {
                props.onChange(o.id);
                close();
              }}
              className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left hover:bg-neutral-100 focus:bg-neutral-100 focus:outline-none"
            >
              <Check size={14} aria-hidden className={`mt-0.5 shrink-0 ${o.id === value ? "text-neutral-900" : "invisible"}`} />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-neutral-900">{o.label}</span>
                {o.hint && <span className="block text-[11px] leading-4 text-neutral-500">{o.hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
