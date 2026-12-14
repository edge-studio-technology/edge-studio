// A7: a seller's listing as buyers will see it in the catalogue, before or after publishing (UAT-M04 "preview").
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { licenceLabel, priceText, PRODUCT_TYPES, type Listing } from "./marketplaceApi";

export function ListingPreview({ listing, onClose }: { listing: Listing; onClose: () => void }) {
  const place = [listing.tags?.country, listing.tags?.region].filter(Boolean).join(", ");
  const facts: [string, string | null | undefined][] = [
    ["Type", PRODUCT_TYPES.find((type) => type.value === listing.type)?.label],
    ["Category", listing.category],
    ["Price", priceText(listing)],
    ["Licence", listing.licence ? licenceLabel(listing.licence) : null],
    ["Format", listing.format],
    ["Availability", listing.availability],
    ["Delivery", listing.deliveryMethod],
    ["Country", place || null],
  ];
  return (
    <Modal
      title={listing.title || "Untitled draft"}
      description="As buyers will see it in the marketplace catalogue."
      onClose={onClose}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {listing.description ? (
        <p className="type-body text-text-primary m-0 whitespace-pre-wrap">{listing.description}</p>
      ) : null}
      <dl className="gap-detail-tight m-0 grid grid-cols-[auto_1fr]">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="type-meta text-text-secondary">{label}</dt>
            <dd className="type-body text-text-primary m-0">{value || "Not set"}</dd>
          </div>
        ))}
      </dl>
      {listing.licence === "Custom" && listing.licenceText ? (
        <p className="type-body text-text-primary m-0 whitespace-pre-wrap">{listing.licenceText}</p>
      ) : null}
    </Modal>
  );
}
