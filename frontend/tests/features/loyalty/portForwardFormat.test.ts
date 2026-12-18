import { describe, expect, it } from "vitest";
import { bonusText, closedCauses, dayLabels, stepsFor, todayInWords } from "../../../src/features/loyalty/portForwardFormat";

describe("bonusText", () => {
  it("shows the configured amount a day", () => {
    expect(bonusText(20)).toBe("+20\u00a0LP a day");
  });

  it("never shows +0 LP", () => {
    expect(bonusText(0)).toBe("Bonus not switched on yet");
  });
});

describe("stepsFor", () => {
  it("has four steps at home", () => {
    expect(stepsFor("home").map((step) => step.name)).toEqual(["Check", "Open your router", "Add the rule", "Test"]);
  });

  it("has three steps and no router on a rented server", () => {
    expect(stepsFor("server").map((step) => step.name)).toEqual(["Check", "Add the rule", "Test"]);
  });
});

describe("todayInWords", () => {
  it("puts progress towards the needed checks in words", () => {
    expect(todayInWords({ reachable: 31, needed: 48, total: 96 }, 20)).toBe("64% of the way to +20\u00a0LP");
  });

  it("says when today already counts", () => {
    expect(todayInWords({ reachable: 50, needed: 48, total: 96 }, 20)).toBe("Today counts: +20\u00a0LP.");
  });

  it("speaks of a bonus day when the bonus is 0", () => {
    expect(todayInWords({ reachable: 24, needed: 48, total: 96 }, 0)).toBe("50% of the way to a bonus day");
    expect(todayInWords({ reachable: 48, needed: 48, total: 96 }, 0)).toBe("Today counts as a bonus day.");
  });

  it("says when there are no checks yet", () => {
    expect(todayInWords(null, 20)).toBe("No checks yet today.");
  });
});

describe("dayLabels", () => {
  it("labels the 14 UTC days before today, oldest first and yesterday last", () => {
    const labels = dayLabels(14, Date.parse("2026-12-18T10:00:00.000Z"));
    expect(labels).toHaveLength(14);
    expect(labels[0]).toBe("4 Dec");
    expect(labels[13]).toBe("17 Dec");
  });
});

describe("closedCauses", () => {
  const status = { localAddress: "192.168.1.23", publicAddress: "203.0.113.7", port: 9001 };

  it("lists home causes in order of likelihood, each with one action", () => {
    const causes = closedCauses("home", status);
    expect(causes.map((cause) => cause.action)).toEqual(["open_router", "show_rule", "test_again", "confirm_mismatch"]);
    expect(causes[1].text).toContain("192.168.1.23");
    expect(causes[3].text).toContain("203.0.113.7");
  });

  it("lists server causes without a router", () => {
    const causes = closedCauses("server", status);
    expect(causes.map((cause) => cause.action)).toEqual(["show_rule", "test_again", "open_node"]);
    expect(causes.some((cause) => /router/i.test(cause.title))).toBe(false);
  });
});
