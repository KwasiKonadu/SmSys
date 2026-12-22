import { AuthShell } from "@/components/shell/auth-shell";

export default function Layout({ children }: { children: React.ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
