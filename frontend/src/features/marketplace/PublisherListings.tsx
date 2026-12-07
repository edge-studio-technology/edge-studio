import { useCallback, useEffect, useState } from "react";
import { Plus, Store } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { CheckboxField } from "../../components/ui/CheckboxField";
import { Modal } from "../../components/ui/Modal";
import { Pill } from "../../components/ui/Pill";
import { EmptyContentState } from "../../components/patterns/EmptyContentState";
import { ErrorContentState } from "../../components/patterns/ErrorContentState";
import { LoadingState } from "../../components/patterns/LoadingState";
import { useToast } from "../../components/ToastProvider";
import type { ApiError } from "../../lib/api";
import { describeLoadFailure } from "../../lib/errors";
import { ListingPreview } from "./ListingPreview";
import { ListingWizard } from "./ListingWizard";
import {
  canPublish,
  getPublisherListings,
  getPublisherSources,
  getRightsDeclaration,
  nextTransitions,
  priceText,
  PRODUCT_TYPES,
  transitionListing,
  type Listing,
  type MarketplaceRole,
  type PublisherSource,
  type RightsDeclaration, getListingFiles, uploadListingFile, type ListingFile
} from "./marketplaceApi";

const ACTION_LABEL = { published: "Publish", paused: "Pause", unpublished: "Unpublish" } as const;

/** The seller's own listings on the marketplace, with the actions their marketplace role allows. */
export function PublisherListings({ role }: { role: MarketplaceRole }) {
  const { showToast } = useToast();
  const [data, setData] = useState<{ listings: Listing[]; sources: PublisherSource[]; files: Record<string, ListingFile> | null } | null>(null);
  const [error, setError] = useState<{ title: string; description: string } | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editing, setEditing] = useState<Listing | null>(null); // A7
  const [previewing, setPreviewing] = useState<Listing | null>(null); // A7
  const [busyId, setBusyId] = useState<string | null>(null);
  const mayPublish = canPublish(role);

  const load = useCallback(async () => {
    setError(null);
    setData(null);
    try {
      // The data files are Edge Studio's own record: failing to read them must not hide the listings (null = unknown).
      const [listings, sources, files] = await Promise.all([getPublisherListings(), getPublisherSources(), getListingFiles().catch(() => null)]);
      setData({ listings, sources, files });
    } catch (failure) {
      // 503 is the backend's "marketplace unreachable"; anything else (e.g. a revoked key) is the marketplace's answer.
      setError(
        (failure as ApiError).status === 503
          ? { title: "Marketplace service unavailable", description: "Edge Studio could not reach the marketplace. Everything else in Edge Studio keeps working; try again in a moment." }
          : { title: "Could not load your listings", description: describeLoadFailure(failure) },
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Publishing first shows the marketplace's rights declaration; it is sent only once the user has accepted it.
  const [declaring, setDeclaring] = useState<{ listing: Listing; declaration: RightsDeclaration; accepted: boolean } | null>(null);
  async function startPublish(listing: Listing) {
    try {
      setDeclaring({ listing, declaration: await getRightsDeclaration(), accepted: false });
    } catch (failure) {
      showToast({ tone: "error", title: "Publish failed", message: failure instanceof Error ? failure.message : undefined });
    }
  }

  async function uploadFile(listing: Listing, file: File | undefined) {
    if (!file) return;
    setBusyId(listing.id);
    try {
      await uploadListingFile(listing.id, file);
      showToast({ tone: "success", title: "Data file uploaded", message: "Buyers download this file through your publisher." });
      await load();
    } catch (failure) {
      showToast({ tone: "error", title: "Upload failed", message: failure instanceof Error ? failure.message : undefined });
    } finally {
      setBusyId(null);
    }
  }

  async function transition(listing: Listing, to: "published" | "paused" | "unpublished", acceptDeclaration?: number) {
    setBusyId(listing.id);
    try {
      await transitionListing(listing.id, to, acceptDeclaration);
      await load();
    } catch (failure) {
      showToast({ tone: "error", title: `${ACTION_LABEL[to]} failed`, message: failure instanceof Error ? failure.message : undefined });
    } finally {
      setBusyId(null);
    }
  }

  if (error) {
    return <ErrorContentState title={error.title} description={error.description} onRetry={() => void load()} />;
  }
  if (!data) return <LoadingState title="Loading your listings" />;

  const wizard = wizardOpen || editing ? (
    <ListingWizard
      sources={data.sources}
      listing={editing ?? undefined}
      onClose={() => {
        setWizardOpen(false);
        setEditing(null);
      }}
      onCreated={() => {
        showToast({ tone: "success", title: editing ? "Listing saved" : "Draft listing saved" });
        setWizardOpen(false);
        setEditing(null);
        void load();
      }}
    />
  ) : null;

  if (data.listings.length === 0) {
    return (
      <>
        <EmptyContentState
          icon={Store}
          title="No listings yet"
          description={
            mayPublish
              ? "Create your first listing: choose one of your Integritas-verified devices, pick Dataset/File or Live Stream, describe the data and set a price. It is saved as a draft until you publish it."
              : "This installation has no listings yet. Your role can view listings but not create or publish them."
          }
          actionLabel={mayPublish ? "Create your first listing" : undefined}
          actionIcon={<Plus aria-hidden />}
          onAction={mayPublish ? () => setWizardOpen(true) : undefined}
        />
        {wizard}
      </>
    );
  }

  return (
    <div className="gap-detail-close flex w-full flex-col">
      {mayPublish ? (
        <Button className="self-end" iconStart={<Plus aria-hidden />} onClick={() => setWizardOpen(true)}>
          New listing
        </Button>
      ) : null}
      {declaring ? (
        <Modal
          title="Rights declaration"
          description={`Publishing "${declaring.listing.title || "Untitled draft"}". The marketplace records your acceptance with this version of the listing.`}
          onClose={() => setDeclaring(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeclaring(null)}>
                Cancel
              </Button>
              <Button
                disabled={!declaring.accepted}
                onClick={() => {
                  const { listing, declaration } = declaring;
                  setDeclaring(null);
                  void transition(listing, "published", declaration.version);
                }}
              >
                Publish
              </Button>
            </>
          }
        >
          <p className="type-body text-text-primary m-0 whitespace-pre-wrap">{declaring.declaration.text}</p>
          <CheckboxField
            label="I accept this declaration"
            checked={declaring.accepted}
            onChange={(event) => setDeclaring({ ...declaring, accepted: event.target.checked })}
          />
        </Modal>
      ) : null}
      <ul className="gap-detail-next m-0 grid list-none p-0">
        {data.listings.map((listing) => (
          <li key={listing.id} className="border-stroke-secondary rounded-soft p-detail-close gap-detail-next flex flex-wrap items-center border">
            <div className="gap-detail-tight flex min-w-0 flex-1 flex-col">
              <span className="type-body-em text-text-primary">{listing.title || "Untitled draft"}</span>
              <span className="type-meta text-text-secondary">
                {PRODUCT_TYPES.find((type) => type.value === listing.type)?.label} · {listing.category ?? "No category"} · {priceText(listing)}
              </span>
              {listing.type === "file" ? (
                <span className="type-meta text-text-secondary break-all">
                  {data.files === null
                    ? "Data file: could not be read."
                    : data.files[listing.id]
                      ? `Data file fingerprint (SHA3-256): ${data.files[listing.id].fingerprint}`
                      : "No data file yet: buyers cannot download until you upload it."}
                </span>
              ) : null}
              {listing.type === "file" && mayPublish ? (
                <input
                  type="file"
                  className="type-meta"
                  aria-label={`Upload data file for ${listing.title || "Untitled draft"}`}
                  disabled={busyId === listing.id}
                  onChange={(event) => void uploadFile(listing, event.target.files?.[0])}
                />
              ) : null}
            </div>
            <Pill tone={listing.state === "published" ? "good" : listing.state === "suspended" ? "error" : "neutral"}>{listing.state}</Pill>
            <Button size="sm" variant="secondary" onClick={() => setPreviewing(listing)}>
              Preview
            </Button>
            {mayPublish && ["draft", "published", "paused"].includes(listing.state) ? (
              <Button size="sm" variant="secondary" disabled={busyId === listing.id} onClick={() => setEditing(listing)}>
                Edit
              </Button>
            ) : null}
            {mayPublish
              ? nextTransitions(listing.state).map((to) => (
                  <Button key={to} size="sm" variant="secondary" disabled={busyId === listing.id} onClick={() => void (to === "published" ? startPublish(listing) : transition(listing, to))}>
                    {ACTION_LABEL[to]}
                  </Button>
                ))
              : null}
          </li>
        ))}
      </ul>
      {wizard}
      {previewing ? <ListingPreview listing={previewing} onClose={() => setPreviewing(null)} /> : null}
    </div>
  );
}
