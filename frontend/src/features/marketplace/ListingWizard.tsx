import { useEffect, useState, type FormEvent } from "react";
import { CheckboxField } from "../../components/ui/CheckboxField";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";
import { InputField } from "../../components/ui/InputField";
import { RadioField } from "../../components/ui/RadioField";
import { SelectField } from "../../components/ui/SelectField";
import { TextareaField } from "../../components/ui/TextareaField";
import { ErrorText } from "../../components/ui/ErrorText";
import type { ApiError } from "../../lib/api";
import {
  CATEGORIES,
  attachNewestReading,
  createListing,
  draftFromListing,
  FORMATS,
  getRightsDeclaration,
  LICENCES,
  PRODUCT_TYPES,
  updateListing,
  type Listing,
  type ListingDraft,
  type PublisherSource,
  type RightsDeclaration,
} from "./marketplaceApi";

const EMPTY: ListingDraft = {
  sourceId: "",
  type: "file",
  title: "",
  category: "",
  description: "",
  format: "",
  licence: "",
  licenceText: "",
  price: "",
  availability: "",
  country: "",
};

/**
 * Creates a draft listing on the marketplace from one of the seller's own sources, or edits one (A7). The sources come
 * from the marketplace's publisher API, so only this seller's sources are offered. An edit keeps the listing's type and
 * source; on a listing that is or was on sale, a new version needs the rights declaration accepted again (X-05).
 */
export function ListingWizard({
  sources,
  listing,
  onClose,
  onCreated,
}: {
  sources: PublisherSource[];
  listing?: Listing;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [draft, setDraft] = useState<ListingDraft>(() => (listing ? draftFromListing(listing) : EMPTY));
  const onSale = listing !== undefined && listing.state !== "draft";
  const [declaration, setDeclaration] = useState<RightsDeclaration | null>(null);
  const [accepted, setAccepted] = useState(false);
  useEffect(() => {
    if (onSale) void getRightsDeclaration().then(setDeclaration, () => setDeclaration(null));
  }, [onSale]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const set = (field: keyof ListingDraft) => (value: string) => setDraft((current) => ({ ...current, [field]: value }));
  const fieldError = (field: string) => (error?.field === field ? error.message : undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (listing) await updateListing(listing.id, draft, accepted && declaration ? declaration.version : undefined);
      else {
        const created = await createListing(draft);
        // A20: a file draft gets its data file at once; if none can be attached yet, publishing tries again and says why.
        if (draft.type === "file") await attachNewestReading(created.id).catch(() => undefined);
      }
      onCreated();
    } catch (failure) {
      const apiError = failure as ApiError;
      const field = (apiError.details?.context as { field?: string } | undefined)?.field;
      setError({ message: apiError.message, field });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={listing ? "Edit listing" : "New listing"}
      description={
        listing
          ? "A change to the price, licence, format or availability makes a new version. Buyers keep the version they bought."
          : "Saved as a draft on the marketplace. Publish it from your listings when it is ready."
      }
      onClose={onClose}
      closeDisabled={saving}
      footer={
        <Button type="submit" form="marketplace-listing-wizard" disabled={saving}>
          {saving ? "Saving…" : listing ? "Save changes" : "Save draft"}
        </Button>
      }
    >
      <form id="marketplace-listing-wizard" className="gap-detail-close grid" onSubmit={submit}>
        {listing ? null : (
        <>
        <fieldset className="gap-detail-next m-0 grid border-0 p-0">
          <legend className="type-body-em text-text-primary mb-detail-next">Product type</legend>
          {PRODUCT_TYPES.map((option) => (
            <RadioField
              key={option.value}
              name="listing-type"
              label={option.label}
              description={option.value === "file" ? "One-off purchase, seller-hosted download" : "Monthly subscription, seller-hosted stream"}
              checked={draft.type === option.value}
              onChange={() => set("type")(option.value)}
            />
          ))}
        </fieldset>
        <SelectField
          label="Source"
          required
          value={draft.sourceId}
          placeholder="Choose a source"
          options={sources.map((source) => ({
            value: source.id,
            label: source.selectable ? source.name : `${source.name} (${source.reason ?? "not available"})`,
            disabled: !source.selectable,
          }))}
          error={fieldError("sourceId")}
          onChange={(event) => set("sourceId")(event.target.value)}
        />
        </>
        )}
        <InputField label="Title" required maxLength={120} value={draft.title} error={fieldError("title")} onChange={(event) => set("title")(event.target.value)} />
        <SelectField
          label="Category"
          required
          value={draft.category}
          placeholder="Choose a category"
          options={CATEGORIES.map((category) => ({ value: category, label: category }))}
          error={fieldError("category")}
          onChange={(event) => set("category")(event.target.value)}
        />
        <TextareaField
          label="Description"
          description="Markdown, up to 5,000 characters."
          required
          maxLength={5000}
          value={draft.description}
          error={fieldError("description")}
          onChange={(event) => set("description")(event.target.value)}
        />
        <SelectField
          label="Format"
          required
          value={draft.format}
          placeholder="Choose a format"
          options={FORMATS.map((format) => ({ value: format, label: format }))}
          error={fieldError("format")}
          onChange={(event) => set("format")(event.target.value)}
        />
        <SelectField
          label="Licence"
          required
          value={draft.licence}
          placeholder="Choose a licence"
          options={LICENCES}
          error={fieldError("licence")}
          onChange={(event) => set("licence")(event.target.value)}
        />
        {draft.licence === "Custom" && (
          <TextareaField
            label="Licence text"
            description="Shown to buyers in full before they accept it. Up to 5,000 characters."
            required
            maxLength={5000}
            value={draft.licenceText}
            error={fieldError("licenceText")}
            onChange={(event) => set("licenceText")(event.target.value)}
          />
        )}
        <InputField
          label={draft.type === "stream" ? "Price per month (USD)" : "Price (USD)"}
          description="0 for free, or 5.00 to 1,000.00."
          required
          inputMode="decimal"
          value={draft.price}
          error={fieldError("price")}
          onChange={(event) => set("price")(event.target.value)}
        />
        <InputField
          label="Availability"
          description="What you commit to, for example the period covered or update frequency."
          required
          value={draft.availability}
          error={fieldError("availability")}
          onChange={(event) => set("availability")(event.target.value)}
        />
        <InputField
          label="Country (optional)"
          description="Two-letter code, for example DE. Buyers can filter the catalogue by country."
          maxLength={2}
          value={draft.country}
          error={fieldError("country")}
          onChange={(event) => set("country")(event.target.value)}
        />
        {onSale && declaration ? (
          <>
            <p className="type-body text-text-primary m-0 whitespace-pre-wrap">{declaration.text}</p>
            <CheckboxField label="I accept this declaration for a new version" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />
          </>
        ) : null}
        {error && !error.field ? <ErrorText>{error.message}</ErrorText> : null}
      </form>
    </Modal>
  );
}
