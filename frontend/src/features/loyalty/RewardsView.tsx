import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Star } from "lucide-react";
import type { ApiError } from "../../lib/api";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Disclosure } from "../../components/ui/Disclosure";
import { TabList } from "../../components/ui/TabList";
import { getLoyaltyEarnings, getLoyaltySummary, getLoyaltyToday, linkLoyaltySeller } from "./loyaltyApi";
import { formatCountdown, formatLp, formatUtcDate, nextUptimeStep, SOURCES } from "./loyaltyFormat";
import type { EarningsRange, LoyaltyEarnings, LoyaltySummary, LoyaltyToday } from "./loyaltyTypes";
import { LoyaltyEarnedGraph } from "./LoyaltyEarnedGraph";
import { LoyaltyHardwareIdCard } from "./LoyaltyHardwareIdCard";
import { LoyaltyHistory } from "./LoyaltyHistory";
import { LoyaltyLoadMessage } from "./LoyaltyLoadMessage";
import { LoyaltyRedeemSection } from "./LoyaltyRedeemSection";
import { LoyaltyReferrals } from "./LoyaltyReferrals";
import { LoyaltyWalletSection } from "./LoyaltyWalletSection";
import { useLoyaltyResource, type LoyaltyResource } from "./useLoyaltyResource";

const RANGES: Array<{ value: EarningsRange; label: string }> = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "12m", label: "12 months" },
];

function Section({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <Card className="gap-detail-next grid w-full">
      <div className="grid gap-detail-close">
        <h2 className="type-title text-text-primary m-0">{title}</h2>
        {note ? <p className="type-meta text-text-tertiary m-0">{note}</p> : null}
      </div>
      {children}
    </Card>
  );
}

function Notice({ children, warning = false }: { children: ReactNode; warning?: boolean }) {
  return (
    <p role="status" className={`type-body gap-detail-close m-0 flex items-start rounded-md border p-pad-tight ${warning ? "border-text-warning" : "border-stroke-secondary"}`}>
      {warning ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> : null}
      <span>{children}</span>
    </p>
  );
}

function Notices({ summary }: { summary: LoyaltySummary }) {
  return (
    <>
      {summary.frozen ? (
        <Notice>
          Your Loyalty Points are frozen. You keep your points and they do not expire while frozen, but you cannot spend them. Use Help &amp; feedback to ask
          for a review. You have 30 days.
        </Notice>
      ) : null}
      {summary.balance.available < 0 ? (
        <Notice>Your balance is below zero. LP you had already spent was taken back, for example after a refund. New LP fills the gap first.</Notice>
      ) : null}
      {summary.expiringSoon ? (
        <Notice warning>
          {formatLp(summary.expiringSoon.lp)} expires on {formatUtcDate(summary.expiringSoon.at)}. Spend it before then, or it is gone. Your oldest LP is spent
          first.
        </Notice>
      ) : null}
    </>
  );
}

function BalanceItem({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="grid gap-detail-close">
      <p className="type-meta m-0 text-white/70">{label}</p>
      <p className="type-title m-0 text-white tabular-nums">{value}</p>
      <p className="type-meta m-0 text-white/70">{hint}</p>
    </div>
  );
}

function BalancePanel({ summary }: { summary: LoyaltySummary }) {
  const { balance, nextExpiry, rules } = summary;
  return (
    <section
      aria-label="Balance"
      className="gap-pad-tight grid rounded-lg bg-black p-pad-relaxed text-white shadow-[0_0_48px_-12px_rgba(109,72,220,0.7)]"
    >
      <div className="grid gap-detail-close">
        <p className="type-meta m-0 flex items-center gap-2 text-white/70">
          <Star className="size-4" aria-hidden /> Available Loyalty Points (LP)
        </p>
        <p className="m-0 text-4xl font-semibold tabular-nums">{formatLp(balance.available)}</p>
      </div>
      <div className="gap-pad-tight grid @2xl:grid-cols-3">
        <BalanceItem label="Pending" value={formatLp(balance.pending)} hint="Earned, not spendable yet" />
        <BalanceItem label="Held" value={formatLp(balance.held)} hint="Reserved for a redemption under review" />
        <BalanceItem
          label="Next expiry"
          value={nextExpiry ? `${formatLp(nextExpiry.lp)} on ${formatUtcDate(nextExpiry.at)}` : "None"}
          hint={`${rules.expiryMonths} months after earning, or after ${rules.inactivityExpiryDays} days with no activity`}
        />
      </div>
    </section>
  );
}

function SmallCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card size="Compact" className="grid gap-detail-close">
      <h3 className="type-body text-text-primary m-0 font-medium">{title}</h3>
      <p className="type-meta text-text-tertiary m-0">{children}</p>
    </Card>
  );
}

function TodayAndDevice({ summary, today }: { summary: LoyaltySummary; today: LoyaltyResource<LoyaltyToday> }) {
  const { device } = summary;
  const todayCard =
    today.state === "ready" && device
      ? (() => {
          const step = nextUptimeStep(today.data.upSlots, summary);
          return (
            <SmallCard title="Today so far">
              Online {today.data.uptimePct}% of today.{step ? ` Reach ${step.uptimePct}% for ${formatLp(step.lp)}.` : ""} Added after the day ends, in{" "}
              {formatCountdown(today.data.dayEndsAt, Date.now())} (midnight UTC).
            </SmallCard>
          );
        })()
      : null;
  const deviceCard = device ? (
    <SmallCard title="This device">
      {device.earning
        ? `${device.tenureDays} days of service: your daily LP is multiplied by ${device.tenureMultiplier}. Only one device per person earns LP.`
        : device.earningDeviceName
          ? `${device.earningDeviceName} earns instead`
          : "This device does not earn LP yet. Only one device per person earns LP."}
    </SmallCard>
  ) : null;
  // A card whose data is missing is left out.
  if (!todayCard && !deviceCard) return null;
  return (
    <div className="gap-detail-next grid @2xl:grid-cols-2">
      {todayCard}
      {deviceCard}
    </div>
  );
}

function Earned({ range, setRange, earnings }: { range: EarningsRange; setRange: (range: EarningsRange) => void; earnings: LoyaltyResource<LoyaltyEarnings> }) {
  return (
    <Section title="LP earned" note="Includes pending LP. Spending LP does not lower it.">
      <TabList label="Range" options={RANGES} value={range} onChange={setRange} />
      {earnings.state === "loading" ? <p className="type-meta text-text-tertiary m-0">Loading…</p> : null}
      {earnings.state === "failed" ? <LoyaltyLoadMessage failure={earnings.failure} onRetry={earnings.reload} /> : null}
      {earnings.state === "ready" ? <LoyaltyEarnedGraph key={range} earnings={earnings.data} /> : null}
    </Section>
  );
}

function WaysToEarn({ earnings }: { earnings: LoyaltyResource<LoyaltyEarnings> }) {
  return (
    <Section title="Ways to earn LP" note="LP shown for the range chosen above.">
      <ul className="m-0 grid list-none gap-0 p-0">
        {SOURCES.map((entry) => (
          <li key={entry.source} className="type-meta flex items-start justify-between gap-detail-next border-t border-stroke-secondary py-2">
            <span>
              <span className="text-text-primary font-medium">{entry.name}</span>
              <span className="text-text-tertiary block">{entry.rule}</span>
            </span>
            {entry.notOpen ? (
              <span className="text-text-tertiary">Not open yet</span>
            ) : entry.source === "port_forward" && earnings.state === "ready" && !earnings.data.totals.port_forward ? (
              <Link to="/node?view=port" className="underline">
                Finish setting up
              </Link>
            ) : (
              <span className="tabular-nums">{earnings.state === "ready" ? formatLp(earnings.data.totals[entry.source] ?? 0) : ""}</span>
            )}
          </li>
        ))}
        <li className="type-meta flex items-start justify-between gap-detail-next border-t border-stroke-secondary py-2">
          <span>
            <span className="text-text-primary font-medium">Quests</span>
            <span className="text-text-tertiary block">Tasks that earn LP.</span>
          </span>
          <span>Later</span>
        </li>
      </ul>
    </Section>
  );
}

function ProgrammeRules({ rules }: { rules: LoyaltySummary["rules"] }) {
  return (
    <Section title="How LP works">
      <div className="type-meta text-text-tertiary grid gap-detail-close">
        <p className="m-0">
          One device per person earns LP. Each day it is online at least half the day (UTC) earns {rules.baseLp} LP, more with higher uptime, and up to{" "}
          {Math.round(rules.tenure.maxBonus * 100)}% more after {rules.tenure.capDays} days of service. Up to {rules.tenure.graceMissedDays} missed days in a row
          keep your days of service; after that each missed day takes off {rules.tenure.decayPerMissedDay}.
        </p>
        <p className="m-0">
          Your first daily report earns a welcome bonus of {rules.welcome.immediateLp} LP, and {rules.welcome.pendingLp} LP more after{" "}
          {rules.welcome.validDaysRequired} online days within {rules.welcome.windowDays} days.
        </p>
        <p className="m-0">
          LP expires {rules.expiryMonths} months after it is earned, or after {rules.inactivityExpiryDays} days with no online day and no sale. All values can
          change; the current ones always apply. Times are UTC.
        </p>
      </div>
    </Section>
  );
}

function SellerLinkCard() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const link = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const linked = await linkLoyaltySeller();
      setResult({ ok: true, text: `Linked Marketplace seller ${linked.sellerId}. Its listings and sales now earn LP.` });
    } catch (error) {
      setResult({ ok: false, text: (error as ApiError).message || "The seller could not be linked. Try again later." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Marketplace seller" note="Link this installation's Marketplace seller to your Integritas account so its listings and sales earn LP.">
      <div>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void link()}>
          Link Marketplace seller
        </Button>
      </div>
      {result ? (
        <p role="status" className={`type-meta m-0 ${result.ok ? "text-text-success" : "text-text-error"}`}>
          {result.text}
        </p>
      ) : null}
    </Section>
  );
}

/** Minima page, Rewards view (LP-06, FR-38 to FR-42, FR-164 to FR-167). Each part loads and fails on its own. */
export function RewardsView() {
  const summary = useLoyaltyResource(getLoyaltySummary, "summary", { intervalMs: 60_000 });
  const ready = summary.state === "ready" && summary.data.hasAccount;
  const today = useLoyaltyResource(getLoyaltyToday, "today", { enabled: ready, intervalMs: 60_000 });
  const [range, setRange] = useState<EarningsRange>("30d");
  const earnings = useLoyaltyResource(() => getLoyaltyEarnings(range), `earnings:${range}`, { enabled: ready });
  const [historyOpened, setHistoryOpened] = useState(false);

  if (summary.state === "loading") return <p className="type-meta text-text-tertiary m-0">Loading Loyalty Points…</p>;
  if (summary.state === "failed") return <LoyaltyLoadMessage failure={summary.failure} onRetry={summary.reload} />;
  if (!summary.data.hasAccount) {
    return (
      <div className="gap-detail-next grid w-full grid-cols-1 @container">
        <Section title="No Loyalty Points yet">
          <p className="type-meta text-text-tertiary m-0">
            Keep this device online and connected to Integritas. Its first daily report, sent after the UTC day ends, earns your welcome bonus.
          </p>
        </Section>
        <ProgrammeRules rules={summary.data.rules} />
        <LoyaltyWalletSection />
        <SellerLinkCard />
        <LoyaltyHardwareIdCard />
        <LoyaltyReferrals />
      </div>
    );
  }

  return (
    <div className="gap-detail-next grid w-full grid-cols-1 @container">
      <Notices summary={summary.data} />
      <BalancePanel summary={summary.data} />
      <TodayAndDevice summary={summary.data} today={today} />
      <LoyaltyRedeemSection available={summary.data.balance.available} onBalanceChanged={summary.refresh} />
      <Earned range={range} setRange={setRange} earnings={earnings} />
      <WaysToEarn earnings={earnings} />
      <LoyaltyWalletSection />
      <ProgrammeRules rules={summary.data.rules} />
      <Card className="grid w-full">
        <Disclosure
          defaultOpen={false}
          title="LP history"
          onToggle={(event) => {
            if ((event.currentTarget as HTMLDetailsElement).open) setHistoryOpened(true);
          }}
        >
          {historyOpened ? <LoyaltyHistory /> : null}
        </Disclosure>
      </Card>
      <SellerLinkCard />
      <LoyaltyHardwareIdCard />
      <LoyaltyReferrals />
    </div>
  );
}
