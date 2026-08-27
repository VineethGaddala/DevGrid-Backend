export const ASSESSMENT_INTEGRITY_EVENT_TYPES = [
  "FULLSCREEN_EXIT",
  "PAGE_HIDDEN",
  "WINDOW_BLUR",
  "ASSESSMENT_EXIT",
  "COPY_ATTEMPT",
  "CONTEXT_MENU_ATTEMPT",
  "BLOCKED_SHORTCUT",
] as const;

export type AssessmentIntegrityEventName = typeof ASSESSMENT_INTEGRITY_EVENT_TYPES[number];
export type AssessmentIntegrityAction = "RECORDED" | "WARN" | "STAGE_FAILED";

const countableEvents = new Set<AssessmentIntegrityEventName>([
  "FULLSCREEN_EXIT",
  "PAGE_HIDDEN",
  "WINDOW_BLUR",
  "ASSESSMENT_EXIT",
]);

export const isAssessmentIntegrityEventName = (value: unknown): value is AssessmentIntegrityEventName =>
  typeof value === "string" && ASSESSMENT_INTEGRITY_EVENT_TYPES.includes(value as AssessmentIntegrityEventName);

export const countsAsIntegrityViolation = (type: AssessmentIntegrityEventName) => countableEvents.has(type);

export const integrityActionForCount = (count: number, counted: boolean): AssessmentIntegrityAction => {
  if (!counted) return "RECORDED";
  return count >= 2 ? "STAGE_FAILED" : "WARN";
};

export const integrityRetryAvailableAt = (failedAt: Date) => new Date(failedAt.getTime() + 15 * 60 * 1000);

export const protectedModeSupported = (body: unknown) => {
  if (!body || typeof body !== "object") return false;
  const input = body as { integrityModeAccepted?: unknown; clientCapabilities?: Record<string, unknown> };
  return input.integrityModeAccepted === true
    && input.clientCapabilities?.desktop === true
    && input.clientCapabilities?.fullscreen === true
    && input.clientCapabilities?.visibilityApi === true;
};
