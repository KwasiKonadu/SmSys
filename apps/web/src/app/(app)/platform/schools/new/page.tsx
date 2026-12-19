import { CreateRegistration } from "./create-registration";

export const metadata = { title: "Register a school · Platform · School Management" };

export default function NewRegistrationPage() {
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">Register a school</h1>
      <p className="text-sm text-foreground/70">
        Start a registration on a school&apos;s behalf, for example after receiving its documents on paper. It
        opens as a draft that you complete and submit like any other, then review. No registrant account is needed.
      </p>
      <CreateRegistration />
    </div>
  );
}
