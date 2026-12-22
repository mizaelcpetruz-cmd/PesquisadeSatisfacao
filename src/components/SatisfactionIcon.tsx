import React from "react";
import { cn } from "@/lib/utils";

interface SatisfactionIconProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  className?: string;
  size?: number;
  variant?: "on-dark" | "on-light" | "auto";
}

export function SatisfactionIcon({
  className = "size-8",
  size,
  variant = "on-dark",
  ...props
}: SatisfactionIconProps) {
  const style = size ? { width: size, height: size } : undefined;

  if (variant === "auto") {
    return (
      <span
        className={cn("inline-flex items-center justify-center shrink-0 select-none", className)}
        style={style}
      >
        <img
          src="/petruz-simbolo.png"
          alt="Petruz"
          className="w-full h-full object-contain dark:hidden"
          draggable={false}
          {...props}
        />
        <img
          src="/petruz-simbolo-branco.png"
          alt="Petruz"
          className="w-full h-full object-contain hidden dark:block"
          draggable={false}
          {...props}
        />
      </span>
    );
  }

  return (
    <img
      src={variant === "on-dark" ? "/petruz-simbolo-branco.png" : "/petruz-simbolo.png"}
      alt="Petruz"
      className={cn("object-contain shrink-0 select-none", className)}
      style={style}
      draggable={false}
      {...props}
    />
  );
}
