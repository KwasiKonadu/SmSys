"use client";

import { Pencil } from "lucide-react";
import { StudentForm } from "@/components/students/student-form";
import { StudentPhotoPanel } from "@/components/students/student-panels";
import { SidePanel } from "@/components/ui/side-panel";
import type { StudentProfile } from "@/lib/types";

/** The button on a student's profile that opens their photograph and details for changing. */
export function EditStudent({ schoolId, student }: { schoolId: string; student: StudentProfile }) {
  return (
    <SidePanel title="Edit details" trigger={<><Pencil aria-hidden className="h-4 w-4" />Edit details</>}>
      {(close) => (
        <>
          <StudentPhotoPanel schoolId={schoolId} student={student} canManage />
          <StudentForm schoolId={schoolId} student={student} canManage onDone={close} />
        </>
      )}
    </SidePanel>
  );
}
