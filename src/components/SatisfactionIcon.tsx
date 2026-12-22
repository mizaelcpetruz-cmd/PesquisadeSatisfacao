import React from "react";
import { cn } from "@/lib/utils";

interface SatisfactionIconProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  className?: string;
  size?: number;
}

export function SatisfactionIcon({ className = "size-8", size, ...props }: SatisfactionIconProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center justify-center rounded-xl bg-white/95 p-1 shadow-sm ring-1 ring-black/5 shrink-0 overflow-hidden",
        className,
      )}
      style={size ? { width: size, height: size } : undefined}
    >
      <img
        src="/petruz-simbolo.png"
        alt="Petruz"
        className="w-full h-full object-contain select-none"
        draggable={false}
        {...props}
      />
    </span>
  );
}
