import { describe, expect, it } from "vitest";
import {
  ASSESSMENT_INTEGRITY_EVENT_TYPES,
  countsAsIntegrityViolation,
  integrityActionForCount,
  integrityRetryAvailableAt,
  isAssessmentIntegrityEventName,
  protectedModeSupported,
} from "./assessmentIntegrityService";

describe("assessmentIntegrityService", () => {
  describe("isAssessmentIntegrityEventName", () => {
    it("accepts every supported event type", () => {
      for (const eventType of ASSESSMENT_INTEGRITY_EVENT_TYPES) {
        expect(isAssessmentIntegrityEventName(eventType)).toBe(true);
      }
    });

    it.each(["UNKNOWN", "", null, undefined, 42, {}])(
      "rejects invalid event values (%s)",
      (value) => {
        expect(isAssessmentIntegrityEventName(value)).toBe(false);
      },
    );
  });

  describe("countsAsIntegrityViolation", () => {
    it.each(["FULLSCREEN_EXIT", "PAGE_HIDDEN", "WINDOW_BLUR", "ASSESSMENT_EXIT"] as const)(
      "%s counts as an integrity violation",
      (eventType) => {
        expect(countsAsIntegrityViolation(eventType)).toBe(true);
      },
    );

    it.each(["COPY_ATTEMPT", "CONTEXT_MENU_ATTEMPT", "BLOCKED_SHORTCUT"] as const)(
      "%s is recorded without counting as a violation",
      (eventType) => {
        expect(countsAsIntegrityViolation(eventType)).toBe(false);
      },
    );
  });

  describe("integrityActionForCount", () => {
    it("records non-counted events without a warning", () => {
      expect(integrityActionForCount(0, false)).toBe("RECORDED");
      expect(integrityActionForCount(5, false)).toBe("RECORDED");
    });

    it("warns for the first counted violation", () => {
      expect(integrityActionForCount(1, true)).toBe("WARN");
    });

    it.each([2, 3, 10])("fails the stage at violation count %i", (count) => {
      expect(integrityActionForCount(count, true)).toBe("STAGE_FAILED");
    });
  });

  describe("integrityRetryAvailableAt", () => {
    it("sets the retry time fifteen minutes after failure", () => {
      const failedAt = new Date("2026-08-26T10:00:00.000Z");

      expect(integrityRetryAvailableAt(failedAt)).toEqual(
        new Date("2026-08-26T10:15:00.000Z"),
      );
    });
  });

  describe("protectedModeSupported", () => {
    it("accepts a user who agreed and has all required capabilities", () => {
      expect(protectedModeSupported({
        integrityModeAccepted: true,
        clientCapabilities: { desktop: true, fullscreen: true, visibilityApi: true },
      })).toBe(true);
    });

    it.each([
      {},
      null,
      "invalid",
      { integrityModeAccepted: false, clientCapabilities: { desktop: true, fullscreen: true, visibilityApi: true } },
      { integrityModeAccepted: true, clientCapabilities: { desktop: false, fullscreen: true, visibilityApi: true } },
      { integrityModeAccepted: true, clientCapabilities: { desktop: true, fullscreen: false, visibilityApi: true } },
      { integrityModeAccepted: true, clientCapabilities: { desktop: true, fullscreen: true, visibilityApi: false } },
      { integrityModeAccepted: true, clientCapabilities: { desktop: true, fullscreen: true } },
    ])("rejects missing or unsupported protected-mode input (%j)", (input) => {
      expect(protectedModeSupported(input)).toBe(false);
    });
  });
});
