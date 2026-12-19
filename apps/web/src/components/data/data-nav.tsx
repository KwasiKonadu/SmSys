import Link from "next/link";

export function DataNav({ schoolId, can }: { schoolId: string; can: Set<string> }) {
  const links = [
    { href: "", label: "Imports", show: can.has("school.imports.read") },
    { href: "/templates", label: "Mapping templates", show: can.has("school.imports.read") },
    { href: "/exports", label: "Exports", show: can.has("school.exports.manage") },
  ].filter((l) => l.show);
  return (
    <nav aria-label="Data" className="flex flex-wrap gap-4 text-sm">
      {links.map((l) => <Link key={l.label} className="underline" href={`/${schoolId}/data${l.href}`}>{l.label}</Link>)}
    </nav>
  );
}
