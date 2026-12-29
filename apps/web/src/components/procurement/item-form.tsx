"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { FieldShell } from "@/components/ui/field-shell";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { PanelFooter } from "@/components/ui/side-panel";
import { TextField } from "@/components/ui/text-field";
import type { CatalogueCategory, CatalogueItem } from "./types";

/**
 * Adds an item, or changes one. Only active categories are offered, with the item's own even when it has since
 * been made inactive. A picture may be chosen while adding; afterwards it is changed on the item's page.
 */
export function ItemForm({ schoolId, slug, item, categories, units, done }: { schoolId: string; slug: string; item?: CatalogueItem; categories: CatalogueCategory[]; units: string[]; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState(item?.name ?? "");
  const [categoryId, setCategoryId] = useState(item?.category?.id ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [file, setFile] = useState<File | null>(null);
  /** Set once the item exists, so a picture that failed cannot make it be added twice. */
  const [added, setAdded] = useState<string | null>(null);
  const base = `/schools/${schoolId}/procurement/items`;
  const options = Object.fromEntries(
    categories.filter((c) => c.status === "ACTIVE" || c.id === item?.category?.id).map((c) => [c.id, c.status === "ACTIVE" ? c.name : `${c.name} (inactive)`]),
  );

  async function save() {
    const json = { name, categoryId: categoryId || undefined, unit, description: description.trim() || null };
    if (item) {
      const result = await run("save", `${base}/${item.id}`, { method: "PATCH", json: { ...json, expectedUpdatedAt: item.updatedAt } });
      if (result.ok) done();
      return;
    }
    const created = await run<{ id: string }>("save", base, { json });
    if (!created.ok) return;
    if (file) {
      const stored = await run("image", `${base}/${created.data.id}/image`, { method: "PUT", body: file, contentType: file.type });
      if (!stored.ok) return setAdded(created.data.id);
    }
    done();
  }

  if (added) {
    return (
      <div className="flex flex-col gap-3">
        <Alert tone="warn">The item was added, but its image was not saved. {error}</Alert>
        <Link className="link text-sm" href={`/${slug}/procurement/catalogue/${added}`}>Open the item to try the image again</Link>
      </div>
    );
  }

  return (
    <form noValidate aria-label={item ? `Edit ${item.name}` : "Add an item"} className="flex flex-1 flex-col gap-4" onSubmit={(event) => (event.preventDefault(), void save())}>
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id="item-name" label="Item name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
      <SelectField id="item-category" label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} options={options} placeholder="Choose a category" error={fields.categoryId} />
      <TextField id="item-unit" label="Unit of measurement" value={unit} onChange={(e) => setUnit(e.target.value)} list="item-units" autoComplete="off" hint="Choose one or type your own, such as box, ream or pack of 10." error={fields.unit} />
      <datalist id="item-units">
        {units.map((u) => <option key={u} value={u} />)}
      </datalist>
      <TextAreaField id="item-description" label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
      {!item && (
        <FieldShell id="item-image" label="Image (optional)" hint="PNG or JPEG, up to 1 MiB.">
          <input id="item-image" type="file" accept="image/png,image/jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </FieldShell>
      )}
      <PanelFooter>
        <Button type="submit" disabled={busy !== null}>{busy ? "Saving…" : item ? "Save changes" : "Add item"}</Button>
      </PanelFooter>
    </form>
  );
}
