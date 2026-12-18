import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LoyaltyReferrals } from "../../../src/features/loyalty/LoyaltyReferrals";
import { referralPage } from "./loyaltyFixtures";

const api = vi.hoisted(() => ({ getLoyaltyReferral: vi.fn(), bindLoyaltyReferral: vi.fn() }));
vi.mock("../../../src/features/loyalty/loyaltyApi", () => api);
const auth = vi.hoisted(() => ({ role: "admin" }));
vi.mock("../../../src/features/auth/hooks", () => ({ useAuth: () => ({ user: { role: auth.role } }) }));

const failure = (status: number, errorCode?: string) => Object.assign(new Error("refused"), { status, errorCode });

function renderSection() {
  return render(
    <MemoryRouter>
      <LoyaltyReferrals />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  auth.role = "admin";
  api.getLoyaltyReferral.mockReset();
  api.bindLoyaltyReferral.mockReset();
  api.getLoyaltyReferral.mockResolvedValue(referralPage());
});

describe("LoyaltyReferrals", () => {
  it("shows the code, link, rules from the API, places, total and one row per person (TC-FR157-01)", async () => {
    renderSection();

    expect(await screen.findByRole("heading", { name: "Invite friends, earn 15%" })).toBeInTheDocument();
    expect(screen.getByText("ABCD2345")).toBeInTheDocument();
    expect(screen.getByText("https://integritas.example/register?lpref=ABCD2345")).toBeInTheDocument();
    expect(screen.getByText(/Up to 30 people can join with them\./)).toBeInTheDocument();
    expect(screen.getByText(/within 72 hours of creating their account/)).toBeInTheDocument();
    expect(screen.getByText(/You both get 200 LP once, when your friend qualifies\./)).toBeInTheDocument();
    expect(screen.getByText(/One level only\./)).toBeInTheDocument();
    expect(screen.getByText(/runs for 90 days\. You need 30 valid days too\. You can get up to 8,000 LP a month/)).toBeInTheDocument();
    expect(screen.getByText("3 of 30 places used")).toBeInTheDocument();
    expect(screen.getByText(/You earned 1,240 LP from referrals/)).toBeInTheDocument();

    const rows = screen.getAllByRole("listitem").filter((item) => item.closest("[aria-label='People you invited']"));
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("Not yet")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Joined 2 Dec 2026. 14 of 30 valid days")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Earning")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Joined 2 Oct 2026. You earn from them until 3 Feb 2027")).toBeInTheDocument();
    expect(within(rows[1]).getByText("1,040 LP")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Deleted account")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Joined 1 Jul 2026. Did not reach 30 valid days in time")).toBeInTheDocument();
    expect(screen.getByText(/share a home connection may be reviewed before a redemption is paid/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Invite code")).not.toBeInTheDocument();
  });

  it("names only uptime as what the share counts today, never port forwarding or sales (FR-179, FR-80)", async () => {
    renderSection();

    expect(await screen.findByText(/You get 15% of the LP your friends earn from uptime\./)).toBeInTheDocument();
    expect(screen.queryByText(/port forwarding|sales/)).not.toBeInTheDocument();
  });

  it("shows the empty state without a forecast (TC-FR160-02)", async () => {
    api.getLoyaltyReferral.mockResolvedValue(referralPage({ items: [], total: 0, peopleCount: 0, totalEarnedLp: 0 }));
    renderSection();

    expect(await screen.findByText("Nobody has joined with your code yet. Copy the link above to invite someone.")).toBeInTheDocument();
    expect(screen.getByText("ABCD2345")).toBeInTheDocument();
  });

  it("says when all places are used", async () => {
    api.getLoyaltyReferral.mockResolvedValue(referralPage({ peopleCount: 30 }));
    renderSection();

    expect(await screen.findByText(/All your places are used\./)).toBeInTheDocument();
  });

  it("copies the code and says so for 4 seconds", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Copy code" }));

    expect(writeText).toHaveBeenCalledWith("ABCD2345");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("asks to copy by hand when copying fails", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) }, configurable: true });
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Copy link" }));

    expect(await screen.findByText("Could not copy. Select it and copy by hand.")).toBeInTheDocument();
  });

  it("pages through the people, 20 at a time", async () => {
    api.getLoyaltyReferral.mockResolvedValue(referralPage({ total: 45, totalPages: 3 }));
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: "Next" }));

    expect(api.getLoyaltyReferral).toHaveBeenLastCalledWith(2);
  });

  it("shows the Integritas message instead of numbers when it cannot load", async () => {
    api.getLoyaltyReferral.mockRejectedValue(failure(404, "loyalty_not_enabled"));
    renderSection();

    expect(await screen.findByText("Loyalty Points aren't switched on yet.")).toBeInTheDocument();
  });

  describe("entering a code (FR-155, FR-156)", () => {
    beforeEach(() => api.getLoyaltyReferral.mockResolvedValue(referralPage({ enterCode: { allowed: true, until: "2026-12-18T09:30:00.000Z" } })));

    it("shows the field with its closing time and what the referrer will see (TC-FR155-06, TC-FR156-01)", async () => {
      renderSection();

      expect(await screen.findByText(/You can add one code until 18 Dec 2026, 09:30 UTC\./)).toBeInTheDocument();
      expect(screen.getByText(/Nothing is taken from your LP\. The person who invited you gets 15% on top, for what you earn from uptime\./)).toBeInTheDocument();
      expect(screen.queryByText(/port forwarding|sales/)).not.toBeInTheDocument(); // FR-179: not open yet
      expect(screen.getByText(/They will see your email with most letters hidden/)).toBeInTheDocument();
    });

    it("asks a non-admin to get an admin instead of showing the field", async () => {
      auth.role = "viewer";
      renderSection();

      expect(await screen.findByText(/Ask an admin to add the code/)).toBeInTheDocument();
      expect(screen.queryByLabelText("Invite code")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Use this code" })).not.toBeInTheDocument();
      expect(api.bindLoyaltyReferral).not.toHaveBeenCalled();
    });

    it("sends the code in capitals without spaces and confirms it", async () => {
      api.bindLoyaltyReferral.mockResolvedValue({ applied: true });
      renderSection();

      await userEvent.type(await screen.findByLabelText("Invite code"), "wxyz 2345");
      await userEvent.click(screen.getByRole("button", { name: "Use this code" }));

      expect(api.bindLoyaltyReferral).toHaveBeenCalledWith("WXYZ2345");
      expect(await screen.findByText(/Code added\. The person who invited you is now linked to your account\./)).toBeInTheDocument();
      expect(screen.queryByLabelText("Invite code")).not.toBeInTheDocument();
    });

    const underField: Array<[string, string]> = [
      ["referral_not_found", "We do not know this code. Check it and try again."],
      ["referral_own_code", "This is your own code. Enter the code of the person who invited you."],
      ["referral_circular", "This person joined with your code, so you cannot use theirs."],
      ["referral_code_full", "This code is full: it has reached the most people it can invite."],
    ];
    for (const [errorCode, text] of underField) {
      it(`shows ${errorCode} under the field`, async () => {
        api.bindLoyaltyReferral.mockRejectedValue(failure(409, errorCode));
        renderSection();

        await userEvent.type(await screen.findByLabelText("Invite code"), "WXYZ2345");
        await userEvent.click(screen.getByRole("button", { name: "Use this code" }));

        expect(await screen.findByText(text)).toBeInTheDocument();
        expect(screen.getByLabelText("Invite code")).toBeInTheDocument();
      });
    }

    const replacing: Array<[string, string]> = [
      ["referral_already_set", "A code is already in use. Your account already has an invite code. It cannot be changed."],
      ["referral_too_late", "It is too late to add a code. Only new accounts can be referred. You still earn all of your own LP."],
    ];
    for (const [errorCode, text] of replacing) {
      it(`replaces the form for ${errorCode}`, async () => {
        api.bindLoyaltyReferral.mockRejectedValue(failure(409, errorCode));
        renderSection();

        await userEvent.type(await screen.findByLabelText("Invite code"), "WXYZ2345");
        await userEvent.click(screen.getByRole("button", { name: "Use this code" }));

        expect(await screen.findByText(text)).toBeInTheDocument();
        expect(screen.queryByLabelText("Invite code")).not.toBeInTheDocument();
      });
    }

    it("says the code was not confirmed when Integritas does not answer", async () => {
      api.bindLoyaltyReferral.mockRejectedValue(failure(503, "integritas_unavailable"));
      renderSection();

      await userEvent.type(await screen.findByLabelText("Invite code"), "WXYZ2345");
      await userEvent.click(screen.getByRole("button", { name: "Use this code" }));

      expect(await screen.findByText("The code was not confirmed. Try again. If it was already added, we will tell you.")).toBeInTheDocument();
    });
  });
});
