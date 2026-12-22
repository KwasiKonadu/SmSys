import Image from "next/image";

/** The school-management mark, from `public/smsyslogo.svg`. Decorative: the name is always written beside it. */
export function Logo({ className }: { className?: string }) {
  return <Image src="/smsyslogo.svg" alt="" aria-hidden width={64} height={64} unoptimized className={className} />;
}
