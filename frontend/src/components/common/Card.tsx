import type { HTMLAttributes, ReactNode } from "react";

interface CardProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  interactive?: boolean;
}

export function Card({ children, interactive = false, className, ...rest }: CardProps) {
  const classes = ["card"];
  if (interactive) {
    classes.push("card-interactive");
  }
  if (className) {
    classes.push(className);
  }
  return (
    <article className={classes.join(" ")} {...rest}>
      {children}
    </article>
  );
}

interface CardBodyProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function CardBody({ children, className, ...rest }: CardBodyProps) {
  return (
    <div className={className ? `card-body ${className}` : "card-body"} {...rest}>
      {children}
    </div>
  );
}
