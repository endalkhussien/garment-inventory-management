"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { FileSpreadsheet, FileText, Upload, X } from "lucide-react";

import { cn } from "@/lib/utils";

type FileDropzoneProps = {
  accept: string;
  disabled?: boolean;
  fileName?: string | null;
  hint?: string;
  icon?: "pdf" | "sheet" | "any";
  onFile: (file: File | null) => void;
};

function DropIcon({ kind }: { kind: "pdf" | "sheet" | "any" }) {
  if (kind === "pdf") {
    return <FileText className="h-10 w-10 text-primary" aria-hidden />;
  }
  if (kind === "sheet") {
    return <FileSpreadsheet className="h-10 w-10 text-success" aria-hidden />;
  }
  return <Upload className="h-10 w-10 text-primary" aria-hidden />;
}

export function FileDropzone({
  accept,
  disabled,
  fileName,
  hint,
  icon = "any",
  onFile,
}: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const pick = useCallback(
    (file: File | null) => {
      onFile(file);
    },
    [onFile],
  );

  return (
    <div
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onClick={() => {
        if (!disabled) inputRef.current?.click();
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!disabled) setDragging(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        if (disabled) return;
        const file = e.dataTransfer.files?.[0] ?? null;
        pick(file);
      }}
      className={cn(
        "relative flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors",
        dragging
          ? "border-primary bg-primary/5"
          : "border-border bg-page/40 hover:border-primary/50 hover:bg-page/70",
        disabled && "pointer-events-none opacity-50",
      )}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          pick(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
      />
      <DropIcon kind={icon} />
      {fileName ? (
        <div className="flex max-w-full items-center gap-2 px-2">
          <p className="truncate text-sm font-medium text-[#0F1B33]">
            {fileName}
          </p>
          <button
            type="button"
            className="rounded-full p-1 text-muted hover:bg-surface hover:text-danger"
            aria-label="Clear file"
            onClick={(e) => {
              e.stopPropagation();
              pick(null);
            }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <>
          <p className="text-sm font-medium text-[#0F1B33]">
            Drop file here or click
          </p>
          {hint ? <p className="text-xs text-muted">{hint}</p> : null}
        </>
      )}
    </div>
  );
}

export function ImportStatChips({
  items,
}: {
  items: Array<{ label: string; value: string | number }>;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => (
        <span
          key={item.label}
          className="inline-flex items-center gap-1.5 rounded-full bg-page px-3 py-1 text-xs font-medium text-[#0F1B33]"
        >
          <span className="text-muted">{item.label}</span>
          <span className="font-data tabular-nums">{item.value}</span>
        </span>
      ))}
    </div>
  );
}

export function ImportPanel({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </div>
  );
}
