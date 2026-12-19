import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";

export type ButtonVariant = "primary" | "gold" | "accent" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm";

function buildClassName(variant: ButtonVariant, size: ButtonSize, extra?: string): string {
  const mappedClass = variant === "danger" ? "ops-btn-danger" : `btn-${variant}`;
  const classes = ["btn", mappedClass];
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
  loading?: boolean;
  className?: string;
  children: ReactNode;
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  disabled,
  className,
  children,
  type = "button",
  ...rest
}: CommonProps & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={buildClassName(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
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
}: Omit<CommonProps, "loading"> & LinkProps) {
  return (
    <Link className={buildClassName(variant, size, className)} {...rest}>
      {children}
    </Link>
  );
}
