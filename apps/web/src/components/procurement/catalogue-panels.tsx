"use client";

import { Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Popup } from "@/components/ui/popup";
import { Alert } from "@/components/ui/section";
import { SidePanel } from "@/components/ui/side-panel";
import { ItemForm } from "./item-form";
import { type CatalogueCategory, type CatalogueItem, imageUrl } from "./types";

type Shared = { schoolId: string; slug: string; categories: CatalogueCategory[]; units: string[] };

export function AddItem(props: Shared) {
  return (
    <SidePanel portal title="Add an item" description="Something the school may need to ask for." trigger={<><Plus aria-hidden className="h-4 w-4" />Add item</>}>
      {(close) => <ItemForm {...props} done={close} />}
    </SidePanel>
  );
}

/** What can be done with one item: change it, switch it on or off, or remove it. */
export function ItemActions({ item, ...props }: Shared & { item: CatalogueItem }) {
  const router = useRouter();
  const { run, busy, error } = useMutation();
  const path = `/schools/${props.schoolId}/procurement/items/${item.id}`;
  const active = item.status === "ACTIVE";
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap gap-2">
        <SidePanel title={`Edit ${item.name}`} trigger={<><Pencil aria-hidden className="h-4 w-4" />Edit</>}>
          {(close) => <ItemForm {...props} item={item} done={close} />}
        </SidePanel>
        <Button variant="secondary" disabled={busy !== null} onClick={() => run("status", path, { method: "PATCH", json: { status: active ? "INACTIVE" : "ACTIVE", expectedUpdatedAt: item.updatedAt } })}>
          {active ? "Deactivate" : "Activate"}
        </Button>
        <Popup variant="secondary" trigger="Delete" title={`Delete ${item.name}?`} description="This cannot be undone. An item that a request refers to cannot be deleted; deactivate it instead.">
          {(close) => <DeleteItem path={path} done={() => (close(), router.push(`/${props.slug}/procurement/catalogue`))} />}
        </Popup>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

function DeleteItem({ path, done }: { path: string; done: () => void }) {
  const { run, busy, error } = useMutation();
  return (
    <>
      {error && <Alert tone="error">{error}</Alert>}
      <Button disabled={busy !== null} onClick={async () => (await run("delete", path, { method: "DELETE", refresh: false })).ok && done()}>Delete item</Button>
    </>
  );
}

export function ImagePanel({ schoolId, item, canManage }: { schoolId: string; item: CatalogueItem; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const [failed, setFailed] = useState<string | null>(null);
  const path = `/schools/${schoolId}/procurement/items/${item.id}/image`;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-4">
        {!item.image ? (
          <p className="text-sm text-muted-foreground">No image.</p>
        ) : failed === item.image.updatedAt ? (
          <p className="text-sm text-muted-foreground">The image could not be loaded.</p>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- served by the authenticated API
          <img src={imageUrl(schoolId, item)} alt={`Image of ${item.name}`} onError={() => setFailed(item.image!.updatedAt)} className="h-32 w-32 rounded border border-border object-contain" />
        )}
        {canManage && (
          <div className="flex flex-col gap-2">
            <label htmlFor="image-file" className="text-xs font-medium text-muted-foreground">{item.image ? "Replace image" : "Upload image"}</label>
            <input
              id="image-file"
              type="file"
              accept="image/png,image/jpeg"
              disabled={busy !== null}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) await run("image", path, { method: "PUT", body: file, contentType: file.type });
              }}
            />
            <p className="text-xs text-muted-foreground">PNG or JPEG, up to 1 MiB.</p>
            {item.image && (
              <Button variant="secondary" disabled={busy !== null} onClick={() => run("remove-image", path, { method: "DELETE" })}>Remove image</Button>
            )}
          </div>
        )}
      </div>
      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
