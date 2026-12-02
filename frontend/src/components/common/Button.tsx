import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";

export type ButtonVariant = "primary" | "gold" | "secondary" | "ghost";
export type ButtonSize = "md" | "sm";

function buildClassName(variant: ButtonVariant, size: ButtonSize, extra?: string): string {
  const classes = ["btn", `btn-${variant}`];
  if (size === "sm") {
    classes.push("btn-sm");
  }
  if (extra) {
    classes.push(extra);
  }
  return classes.join(" ");
}

interface CommonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
}

export function Button({
  variant = "primary",
  size = "md",
  className,
  children,
  type = "button",
  ...rest
}: CommonProps & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} className={buildClassName(variant, size, className)} {...rest}>
      {children}
    </button>
  );
}

export function ButtonLink({
  variant = "primary",
  size = "md",
  className,
  children,
  ...rest
}: CommonProps & LinkProps) {
  return (
    <Link className={buildClassName(variant, size, className)} {...rest}>
      {children}
    </Link>
  );
}
