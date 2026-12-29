"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Popup } from "@/components/ui/popup";
import { Alert } from "@/components/ui/section";
import { PanelFooter, SidePanel } from "@/components/ui/side-panel";
import { TextField } from "@/components/ui/text-field";
import type { CatalogueCategory } from "./types";

const base = (schoolId: string) => `/schools/${schoolId}/procurement/categories`;

function CategoryForm({ schoolId, category, done }: { schoolId: string; category?: CatalogueCategory; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState(category?.name ?? "");
  return (
    <form
      noValidate
      aria-label={category ? `Rename ${category.name}` : "Add a category"}
      className="flex flex-1 flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = category
          ? await run("save", `${base(schoolId)}/${category.id}`, { method: "PATCH", json: { name, expectedUpdatedAt: category.updatedAt } })
          : await run("save", base(schoolId), { json: { name } });
        if (result.ok) done();
      }}
    >
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id={`category-name-${category?.id ?? "new"}`} label="Category name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
      {category ? (
        <Button type="submit" disabled={busy !== null}>Save name</Button>
      ) : (
        <PanelFooter><Button type="submit" disabled={busy !== null}>{busy ? "Adding…" : "Add category"}</Button></PanelFooter>
      )}
    </form>
  );
}

export function AddCategory({ schoolId }: { schoolId: string }) {
  return (
    <SidePanel portal title="Add a category" description="A heading to file catalogue items under." trigger={<><Plus aria-hidden className="h-4 w-4" />Add category</>}>
      {(close) => <CategoryForm schoolId={schoolId} done={close} />}
    </SidePanel>
  );
}

export function CategoryActions({ schoolId, category }: { schoolId: string; category: CatalogueCategory }) {
  const { run, busy, error } = useMutation();
  const path = `${base(schoolId)}/${category.id}`;
  const setStatus = (status: CatalogueCategory["status"]) => run("status", path, { method: "PATCH", json: { status, expectedUpdatedAt: category.updatedAt } });
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap justify-end gap-2">
        <Popup small variant="secondary" trigger="Rename" label={`Rename ${category.name}`} title={`Rename ${category.name}`}>
          {(close) => <CategoryForm schoolId={schoolId} category={category} done={close} />}
        </Popup>
        {category.status === "ACTIVE" ? (
          <Popup
            small
            variant="secondary"
            trigger="Deactivate"
            label={`Deactivate ${category.name}`}
            title={`Deactivate ${category.name}?`}
            description={`The ${category.itemCount} item(s) in it stay in the catalogue as they are. No new item can be added to it, or moved into it, until it is active again.`}
          >
            {(close) => (
              <>
                {error && <Alert tone="error">{error}</Alert>}
                <Button disabled={busy !== null} onClick={async () => (await setStatus("INACTIVE")).ok && close()}>Deactivate category</Button>
              </>
            )}
          </Popup>
        ) : (
          <Button variant="secondary" className="h-8 px-3" disabled={busy !== null} aria-label={`Activate ${category.name}`} onClick={() => setStatus("ACTIVE")}>Activate</Button>
        )}
        {category.itemCount === 0 && (
          <Button variant="secondary" className="h-8 px-3" disabled={busy !== null} aria-label={`Delete ${category.name}`} onClick={() => run("delete", path, { method: "DELETE" })}>Delete</Button>
        )}
      </div>
      {error && <p className="text-destructive text-xs">{error}</p>}
    </div>
  );
}
