import assert from "node:assert/strict";
import test from "node:test";
import {
  countsAsIntegrityViolation,
  integrityActionForCount,
  integrityRetryAvailableAt,
  isAssessmentIntegrityEventName,
  protectedModeSupported,
} from "./assessmentIntegrityService";

test("focus interruptions count while copy deterrents are audit-only", () => {
  assert.equal(countsAsIntegrityViolation("FULLSCREEN_EXIT"), true);
  assert.equal(countsAsIntegrityViolation("ASSESSMENT_EXIT"), true);
  assert.equal(countsAsIntegrityViolation("COPY_ATTEMPT"), false);
  assert.equal(integrityActionForCount(1, true), "WARN");
  assert.equal(integrityActionForCount(2, true), "STAGE_FAILED");
  assert.equal(integrityActionForCount(1, false), "RECORDED");
});

test("protected-mode capability contract is strict", () => {
  assert.equal(protectedModeSupported({
    integrityModeAccepted: true,
    clientCapabilities: { desktop: true, fullscreen: true, visibilityApi: true },
  }), true);
  assert.equal(protectedModeSupported({
    integrityModeAccepted: true,
    clientCapabilities: { desktop: false, fullscreen: true, visibilityApi: true },
  }), false);
  assert.equal(isAssessmentIntegrityEventName("PAGE_HIDDEN"), true);
  assert.equal(isAssessmentIntegrityEventName("UNKNOWN"), false);
});

test("integrity cooldown lasts fifteen minutes", () => {
  const failedAt = new Date("2026-08-26T10:00:00.000Z");
  assert.equal(integrityRetryAvailableAt(failedAt).toISOString(), "2026-08-26T10:15:00.000Z");
});
