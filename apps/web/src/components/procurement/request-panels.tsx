"use client";

import { Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { FieldShell, invalidProps } from "@/components/ui/field-shell";
import { TextAreaField } from "@/components/ui/fields";
import { Popup } from "@/components/ui/popup";
import { Alert } from "@/components/ui/section";
import { PanelFooter, SidePanel } from "@/components/ui/side-panel";
import { TextField } from "@/components/ui/text-field";
import { formatMoney } from "@/lib/labels";
import { RequestForm } from "./request-form";
import type { OfferedItem, ProcurementRequest, RequestLine } from "./request-types";

type Offered = { items: OfferedItem[]; units: string[] };
type Draft = { schoolId: string; request: ProcurementRequest };

const pathOf = ({ schoolId, request }: Draft) => `/schools/${schoolId}/procurement/requests/${request.id}`;

/** One line of a draft: chosen from the catalogue, or described in the requester's own words. */
function LineForm({ items, units, line, done, ...draft }: Draft & Offered & { line?: RequestLine; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  // A closed panel keeps its form on the page, so every form needs ids of its own for its labels to find its fields.
  const id = useId();
  const [source, setSource] = useState<"catalogue" | "other">(line ? (line.itemId ? "catalogue" : "other") : items.length ? "catalogue" : "other");
  // An item that can no longer be chosen is not put back in the list.
  const [itemId, setItemId] = useState(line?.itemId && items.some((i) => i.id === line.itemId) ? line.itemId : "");
  const [description, setDescription] = useState(line && !line.itemId ? line.description : "");
  const [unit, setUnit] = useState(line && !line.itemId ? line.unit : "");
  const [quantity, setQuantity] = useState(line?.quantity ?? "");
  const [cost, setCost] = useState(line?.estimatedUnitCost ?? "");
  const [specifications, setSpecifications] = useState(line?.specifications ?? "");
  const chosen = items.find((i) => i.id === itemId);
  const keeping = !!line?.itemId && !itemId && source === "catalogue";
  const categories = [...new Set(items.map((i) => i.category))];

  async function save() {
    const json = {
      expectedUpdatedAt: draft.request.updatedAt,
      quantity,
      estimatedUnitCost: cost.trim() || null,
      specifications: specifications.trim() || null,
      // A line keeping the item it has says nothing about it.
      ...(source === "catalogue" ? (keeping ? {} : { itemId: itemId || null }) : { itemId: null, description, unit }),
    };
    const result = line
      ? await run("save", `${pathOf(draft)}/lines/${line.id}`, { method: "PATCH", json })
      : await run("save", `${pathOf(draft)}/lines`, { json });
    if (result.ok) done();
  }

  return (
    <form noValidate aria-label={line ? `Edit ${line.description}` : "Add an item"} className="flex flex-1 flex-col gap-4" onSubmit={(event) => (event.preventDefault(), void save())}>
      {error && <Alert tone="error">{error}</Alert>}
      {line?.unavailable && <Alert tone="warn">{line.unavailable} Choose another item, or remove this line.</Alert>}
      <fieldset className="flex flex-wrap gap-4 text-sm">
        <legend className="mb-1.5 text-xs font-medium text-muted-foreground">What do you need?</legend>
        <label className="flex items-center gap-2"><input type="radio" name={`${id}-source`} checked={source === "catalogue"} onChange={() => setSource("catalogue")} />From the catalogue</label>
        <label className="flex items-center gap-2"><input type="radio" name={`${id}-source`} checked={source === "other"} onChange={() => setSource("other")} />Something not listed</label>
      </fieldset>
      {source === "catalogue" ? (
        <FieldShell id={`${id}-item`} label="Catalogue item" error={fields.itemId} hint={chosen ? `Requested by the ${chosen.unit}. ${chosen.description ?? ""}` : items.length ? undefined : "There is nothing in the catalogue to choose from."}>
          <select id={`${id}-item`} {...invalidProps(`${id}-item`, fields.itemId)} className="h-9 px-3 text-sm" value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">{keeping && !line.unavailable ? `Keep ${line.description}` : "Choose an item"}</option>
            {categories.map((category) => (
              <optgroup key={category} label={category}>
                {items.filter((i) => i.category === category).map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
              </optgroup>
            ))}
          </select>
        </FieldShell>
      ) : (
        <>
          <TextField id={`${id}-description`} label="Item" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
          <TextField id={`${id}-unit`} label="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} list={`${id}-units`} autoComplete="off" hint="Such as each, box or ream." error={fields.unit} />
          <datalist id={`${id}-units`}>{units.map((u) => <option key={u} value={u} />)}</datalist>
        </>
      )}
      <TextField id={`${id}-quantity`} label="Quantity" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} error={fields.quantity} />
      <TextField id={`${id}-cost`} label={`Estimated unit cost in ${draft.request.currency} (optional)`} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} hint="A guide only. It is not a price or a payment." error={fields.estimatedUnitCost} />
      <TextAreaField id={`${id}-specifications`} label="Specifications (optional)" value={specifications} onChange={(e) => setSpecifications(e.target.value)} error={fields.specifications} />
      <PanelFooter>
        <Button type="submit" disabled={busy !== null}>{busy ? "Saving…" : line ? "Save item" : "Add to request"}</Button>
      </PanelFooter>
    </form>
  );
}

export function AddLine(props: Draft & Offered) {
  return (
    <SidePanel portal title="Add an item" trigger={<><Plus aria-hidden className="h-4 w-4" />Add item</>}>
      {(close) => <LineForm {...props} done={close} />}
    </SidePanel>
  );
}

export function LineActions({ line, ...props }: Draft & Offered & { line: RequestLine }) {
  const { run, busy, error } = useMutation();
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex justify-end gap-2">
        <SidePanel portal title={`Edit ${line.description}`} trigger="Edit">
          {(close) => <LineForm {...props} line={line} done={close} />}
        </SidePanel>
        <Button variant="secondary" disabled={busy !== null} aria-label={`Remove ${line.description}`} onClick={() => run("remove", `${pathOf(props)}/lines/${line.id}?expectedUpdatedAt=${encodeURIComponent(props.request.updatedAt)}`, { method: "DELETE" })}>
          Remove
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function EditDetails({ slug, departments, ...draft }: Draft & { slug: string; departments: { id: string; name: string }[] }) {
  return (
    <SidePanel title="Edit request details" trigger={<><Pencil aria-hidden className="h-4 w-4" />Edit details</>}>
      {(close) => <RequestForm schoolId={draft.schoolId} slug={slug} departments={departments} request={draft.request} done={close} />}
    </SidePanel>
  );
}

function Confirm({ path, stamp, label, done, reason }: { path: string; stamp: string; label: string; done: () => void; /** whether to offer saying why */ reason?: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const id = useId();
  const [why, setWhy] = useState("");
  return (
    <>
      {error && <Alert tone="error">{Object.values(fields)[0] ?? error}</Alert>}
      {reason && <TextAreaField id={`${id}-reason`} label="Reason for cancelling (optional)" value={why} onChange={(e) => setWhy(e.target.value)} />}
      <Button disabled={busy !== null} onClick={async () => (await run("confirm", path, { json: { expectedUpdatedAt: stamp, ...(reason && { reason: why.trim() }) } })).ok && done()}>
        {busy ? "Working…" : label}
      </Button>
    </>
  );
}

export function SubmitRequest(draft: Draft) {
  const { totals, currency, reference, updatedAt } = draft.request;
  const estimate = totals.estimatedTotal ? ` Estimated total ${formatMoney(totals.estimatedTotal, currency)}.` : "";
  return (
    <Popup trigger="Submit for approval" title={`Submit ${reference}?`} description={`${totals.lineCount} item(s).${estimate} Once submitted it cannot be edited. You can cancel it only if nobody is left who can approve it.`}>
      {(close) => <Confirm path={`${pathOf(draft)}/submit`} stamp={updatedAt} label="Submit request" done={close} />}
    </Popup>
  );
}

export function CancelRequest(draft: Draft) {
  const { reference, updatedAt, status } = draft.request;
  const waiting = status === "SUBMITTED" ? "It will no longer be considered for approval. " : "";
  return (
    <Popup variant="secondary" trigger="Cancel request" title={`Cancel ${reference}?`} description={`${waiting}A cancelled request cannot be reopened. It stays in your list and its number is not used again.`}>
      {(close) => <Confirm path={`${pathOf(draft)}/cancel`} stamp={updatedAt} label="Yes, cancel it" reason={status === "SUBMITTED"} done={close} />}
    </Popup>
  );
}

/** Approving or rejecting the level the request has reached; the level is sent, so a stale page decides nothing. */
function Decide({ path, level, kind, done }: { path: string; level: number; kind: "approve" | "reject"; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const id = useId();
  const [comment, setComment] = useState("");
  return (
    <form
      noValidate
      aria-label={kind === "approve" ? "Approve request" : "Reject request"}
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if ((await run("decide", `${path}/${kind}`, { json: { level, comment: comment.trim() } })).ok) done();
      }}
    >
      {error && !fields.comment && <Alert tone="error">{error}</Alert>}
      <TextAreaField id={`${id}-comment`} label={kind === "approve" ? "Comment (optional)" : "Reason for rejecting"} value={comment} onChange={(e) => setComment(e.target.value)} error={fields.comment} />
      <Button type="submit" disabled={busy !== null}>{busy ? "Working…" : kind === "approve" ? "Confirm approval" : "Confirm rejection"}</Button>
    </form>
  );
}

export function ApproveRequest(draft: Draft) {
  const { reference, approval } = draft.request;
  const after = approval!.level < approval!.levels ? "It then moves to the next level." : "This is the last level: the request will be fully approved.";
  return (
    <Popup trigger="Approve" title={`Approve ${reference}?`} description={`${approval!.levelName} (level ${approval!.level} of ${approval!.levels}). ${after}`}>
      {(close) => <Decide path={pathOf(draft)} level={approval!.level} kind="approve" done={close} />}
    </Popup>
  );
}

export function RejectRequest(draft: Draft) {
  const { reference, approval } = draft.request;
  return (
    <Popup variant="secondary" trigger="Reject" title={`Reject ${reference}?`} description="Rejection ends the request. It cannot be reopened, and the requester will see your reason.">
      {(close) => <Decide path={pathOf(draft)} level={approval!.level} kind="reject" done={close} />}
    </Popup>
  );
}
