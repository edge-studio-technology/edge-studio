import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ApiError } from "../../lib/api";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { InputField } from "../../components/ui/InputField";
import { useAuth } from "../auth/hooks";
import { bindLoyaltyReferral, getLoyaltyReferral } from "./loyaltyApi";
import { formatLp, formatUtc, formatUtcDate } from "./loyaltyFormat";
import type { LoyaltyReferralPage, LoyaltyReferralRow } from "./loyaltyTypes";
import { LoyaltyLoadMessage } from "./LoyaltyLoadMessage";
import { useLoyaltyResource } from "./useLoyaltyResource";

const CODE_LENGTH = 8;
const COPIED_MS = 4000;

// A refused code keeps its reason (FR-155). These stay under the field; already_set and too_late replace the form.
const UNDER_FIELD: Record<string, string> = {
  referral_not_found: "We do not know this code. Check it and try again.",
  referral_invalid: "We do not know this code. Check it and try again.",
  referral_own_code: "This is your own code. Enter the code of the person who invited you.",
  referral_circular: "This person joined with your code, so you cannot use theirs.",
  referral_code_full: "This code is full: it has reached the most people it can invite.",
};
const REPLACES_FORM: Record<string, string> = {
  referral_already_set: "A code is already in use. Your account already has an invite code. It cannot be changed.",
  referral_too_late: "It is too late to add a code. Only new accounts can be referred. You still earn all of your own LP.",
};
const NOT_CONFIRMED = "The code was not confirmed. Try again. If it was already added, we will tell you.";

function CopyRow({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), COPIED_MS);
  };
  return (
    <div className="grid gap-detail-close">
      <p className="type-meta text-text-tertiary m-0">Your {label}</p>
      <div className="flex flex-wrap items-center gap-detail-next">
        <code className="type-body text-text-primary break-all rounded-sm border border-stroke-secondary px-2 py-1">{value}</code>
        <Button type="button" variant="secondary" size="sm" aria-label={state === "copied" ? "Copied" : `Copy ${label}`} onClick={() => void copy()}>
          {state === "copied" ? "Copied" : "Copy"}
        </Button>
      </div>
      {state === "failed" ? <p className="type-meta text-text-error m-0">Could not copy. Select it and copy by hand.</p> : null}
    </div>
  );
}

function EnterCode({ view }: { view: LoyaltyReferralPage }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !code) return;
    setBusy(true);
    setFieldError(null);
    setNotice(null);
    try {
      await bindLoyaltyReferral(code);
      setOutcome({ ok: true, text: "Code added. The person who invited you is now linked to your account. You do not need to do anything else." });
    } catch (error) {
      const { errorCode, message } = error as ApiError;
      if (errorCode && REPLACES_FORM[errorCode]) setOutcome({ ok: false, text: REPLACES_FORM[errorCode] });
      else if (errorCode && UNDER_FIELD[errorCode]) setFieldError(UNDER_FIELD[errorCode]);
      else if (errorCode === "integritas_unavailable" || !errorCode) setNotice(NOT_CONFIRMED);
      else setNotice(message || NOT_CONFIRMED);
    } finally {
      setBusy(false);
    }
  };

  if (outcome) {
    return (
      <p role="status" className={`type-body m-0 rounded-md border p-pad-tight ${outcome.ok ? "border-stroke-secondary" : "border-text-warning"}`}>
        {outcome.text}
      </p>
    );
  }
  return (
    <form className="grid gap-detail-next rounded-md border border-stroke-secondary p-pad-tight" onSubmit={(event) => void submit(event)}>
      <div className="grid gap-detail-close">
        <h3 className="type-body text-text-primary m-0 font-medium">Have a code?</h3>
        <p className="type-meta text-text-tertiary m-0">
          Did someone invite you? You can add one code{view.enterCode.until ? ` until ${formatUtc(view.enterCode.until)}` : ""}. It cannot be changed afterwards,
          and nobody can refer you later.
        </p>
      </div>
      <InputField
        label="Invite code"
        value={code}
        maxLength={CODE_LENGTH}
        autoComplete="off"
        spellCheck={false}
        error={fieldError ?? undefined}
        onChange={(event) => setCode(event.target.value.replace(/[\s-]/g, "").toUpperCase().slice(0, CODE_LENGTH))}
      />
      <p className="type-meta text-text-tertiary m-0">
        Nothing is taken from your LP. The person who invited you gets {view.sharePct}% on top, for what you earn from uptime, port forwarding and sales. You
        both also get {formatLp(view.bonusLp)} once, when you qualify.
      </p>
      <p className="type-meta text-text-tertiary m-0">
        They will see your email with most letters hidden (like j***@g***.com), the day you joined, your progress, and the LP they get from you. From that amount
        they can work out roughly what you earned.
      </p>
      {notice ? (
        <p role="status" className="type-meta text-text-error m-0">
          {notice}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={busy || !code}>
          Use this code
        </Button>
      </div>
    </form>
  );
}

function rowLines(row: LoyaltyReferralRow): { label: string; detail: string } {
  const joined = `Joined ${formatUtcDate(row.joinedAt)}.`;
  if (row.status === "pending") return { label: "Not yet", detail: `${joined} ${row.validDays} of ${row.neededDays} valid days` };
  if (row.status === "earning") {
    return { label: "Earning", detail: row.shareEndsAt ? `${joined} You earn from them until ${formatUtcDate(row.shareEndsAt)}` : joined };
  }
  if (row.endReason === "not_qualified") return { label: "Ended", detail: `${joined} Did not reach ${row.neededDays} valid days in time` };
  return { label: "Ended", detail: row.shareEndsAt ? `${joined} Ended ${formatUtcDate(row.shareEndsAt)}` : joined };
}

function People({ view, onPage }: { view: LoyaltyReferralPage; onPage: (page: number) => void }) {
  return (
    <div className="grid gap-detail-next">
      <h3 className="type-body text-text-primary m-0 font-medium">People you invited</h3>
      <p className="type-meta text-text-tertiary m-0">
        <span>
          {view.peopleCount} of {view.maxPeople} places used
        </span>
        <span>. You earned {formatLp(view.totalEarnedLp)} from referrals.</span>
      </p>
      {view.peopleCount >= view.maxPeople ? (
        <p className="type-meta text-text-tertiary m-0">All your places are used. Nobody else can join with your code. You keep earning from the people below as before.</p>
      ) : null}
      {view.items.length === 0 ? (
        <p className="type-meta text-text-tertiary m-0">Nobody has joined with your code yet. Copy the link above to invite someone.</p>
      ) : (
        <ul aria-label="People you invited" className="m-0 grid list-none gap-0 p-0">
          {view.items.map((row) => {
            const lines = rowLines(row);
            return (
              <li key={row.id} className="type-meta flex items-start justify-between gap-detail-next border-t border-stroke-secondary py-2">
                <span>
                  <span className="text-text-primary font-medium">{row.deleted ? "Deleted account" : row.maskedEmail}</span>
                  <span className="text-text-tertiary block">{lines.detail}</span>
                </span>
                <span className="grid justify-items-end">
                  <span>{lines.label}</span>
                  <span className="tabular-nums">{formatLp(row.earnedLp)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {view.totalPages > 1 ? (
        <div className="type-meta flex flex-wrap items-center justify-end gap-detail-next">
          <Button type="button" variant="ghost" size="sm" disabled={view.page <= 1} onClick={() => onPage(view.page - 1)}>
            Previous
          </Button>
          <span>
            Page {view.page} of {view.totalPages}
          </span>
          <Button type="button" variant="ghost" size="sm" disabled={view.page >= view.totalPages} onClick={() => onPage(view.page + 1)}>
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Rewards view, referral section (LP-11, FR-155 to FR-160): the owner's invite code, the rules and the people who joined. */
export function LoyaltyReferrals() {
  const [page, setPage] = useState(1);
  const isAdmin = useAuth().user?.role === "admin"; // binding is an admin-only route
  const referral = useLoyaltyResource(() => getLoyaltyReferral(page), `referral:${page}`);

  if (referral.state !== "ready") {
    return (
      <Card className="gap-detail-next grid w-full">
        <h2 className="type-title text-text-primary m-0">Invite friends</h2>
        {referral.state === "loading" ? <p className="type-meta text-text-tertiary m-0">Loading…</p> : <LoyaltyLoadMessage failure={referral.failure} onRetry={referral.reload} />}
      </Card>
    );
  }

  const view = referral.data;
  return (
    <Card className="gap-detail-next grid w-full">
      <div className="grid gap-detail-close">
        <h2 className="type-title text-text-primary m-0">Invite friends, earn {view.sharePct}%</h2>
        <p className="type-meta text-text-tertiary m-0">You get {view.sharePct}% of the LP your friends earn from uptime, port forwarding and sales.</p>
      </div>
      {view.enterCode.allowed ? (
        isAdmin ? (
          <EnterCode view={view} />
        ) : (
          <p className="type-meta text-text-tertiary m-0 rounded-md border border-stroke-secondary p-pad-tight">Have a code? Ask an admin to add the code.</p>
        )
      ) : null}
      <div className="gap-detail-next grid @2xl:grid-cols-2">
        <CopyRow label="code" value={view.code} />
        <CopyRow label="link" value={view.shareUrl} />
      </div>
      <p className="type-meta text-text-tertiary m-0">
        Your code and link never change or expire. Up to {view.maxPeople} people can join with them. Your friend must use the link when they register, or enter
        the code in Edge Studio within {view.codeWindowHours} hours of creating their account. A person can be referred only once, by one person.
      </p>
      <ol className="type-meta text-text-tertiary m-0 grid gap-detail-close pl-5">
        <li>You get {view.sharePct}% of the LP your friend earns from uptime, port forwarding and sales.</li>
        <li>It is added on top. Your friend keeps 100% of their LP. Nothing is taken from them.</li>
        <li>You both get {formatLp(view.bonusLp)} once, when your friend qualifies.</li>
        <li>One level only. You earn only from people who used your code. If your friend invites someone, you get nothing for that person.</li>
      </ol>
      <p className="type-meta text-text-tertiary m-0">
        The share starts when your friend qualifies, usually after {view.validPingDays} valid days online, and runs for {view.shareDays} days. You need{" "}
        {view.validPingDays} valid days too. You can get up to {formatLp(view.monthlyCapLp)} a month from all friends together.
      </p>
      <People view={view} onPage={setPage} />
      <p className="type-meta text-text-tertiary m-0">
        You only see what you earned from each person, never their balance. They never see yours. Referrals between people who share a home connection may be
        reviewed before a redemption is paid.
      </p>
    </Card>
  );
}
