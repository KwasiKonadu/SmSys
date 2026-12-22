import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

const styles = { primary: "btn-primary", secondary: "btn-outline" };

export function Button({
  variant = "primary",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof styles }) {
  return <button className={cn("btn", styles[variant], className)} {...props} />;
}
