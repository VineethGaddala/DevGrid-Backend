import type { TranscriptSection } from "../types/assessment";

export class TranscriptValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptValidationError";
  }
}

interface TranscriptCue {
  startMs: number;
  endMs: number;
  text: string;
}

const timestampPattern = /^(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}$/;

export const parseTimestampMs = (value: string) => {
  const normalized = value.trim().replace(",", ".");
  if (!timestampPattern.test(normalized)) throw new TranscriptValidationError(`Invalid timestamp: ${value}`);
  const parts = normalized.split(":");
  const secondsPart = parts.pop();
  const minutesPart = parts.pop();
  if (!secondsPart || !minutesPart) throw new TranscriptValidationError(`Invalid timestamp: ${value}`);
  const [secondsText, millisecondsText] = secondsPart.split(".");
  const hours = parts.length ? Number(parts[0]) : 0;
  const minutes = Number(minutesPart);
  const seconds = Number(secondsText);
  const milliseconds = Number(millisecondsText);
  if (minutes > 59 || seconds > 59) throw new TranscriptValidationError(`Invalid timestamp: ${value}`);
  return (((hours * 60 + minutes) * 60) + seconds) * 1000 + milliseconds;
};

const cleanCueText = (value: string) => value
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/gi, " ")
  .replace(/&amp;/gi, "&")
  .replace(/&lt;/gi, "<")
  .replace(/&gt;/gi, ">")
  .replace(/&quot;/gi, '"')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
  .replace(/\s+/g, " ")
  .trim();

const parseCues = (content: string): TranscriptCue[] => {
  const lines = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const cues: TranscriptCue[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = (lines[index] ?? "").trim();
    if (!line || line === "WEBVTT" || /^NOTE(?:\s|$)/.test(line)) {
      index += 1;
      continue;
    }
    const timingIndex = line.includes("-->") ? index : index + 1;
    const timingLine = (lines[timingIndex] ?? "").trim();
    if (!timingLine.includes("-->")) {
      index += 1;
      continue;
    }
    const [rawStart, rawEndWithSettings] = timingLine.split("-->").map((part) => part.trim());
    const rawEnd = rawEndWithSettings?.split(/\s+/)[0];
    if (!rawStart || !rawEnd) throw new TranscriptValidationError("Transcript contains an incomplete timestamp range.");
    const startMs = parseTimestampMs(rawStart);
    const endMs = parseTimestampMs(rawEnd);
    const textLines: string[] = [];
    index = timingIndex + 1;
    while (index < lines.length && (lines[index] ?? "").trim()) {
      textLines.push(lines[index] ?? "");
      index += 1;
    }
    const cueText = cleanCueText(textLines.join(" "));
    if (cueText) cues.push({ startMs, endMs, text: cueText });
  }

  if (!cues.length) throw new TranscriptValidationError("A timestamped VTT or SRT transcript is required.");
  for (let cueIndex = 0; cueIndex < cues.length; cueIndex += 1) {
    const cue = cues[cueIndex];
    const previous = cues[cueIndex - 1];
    if (!cue || cue.endMs <= cue.startMs) {
      throw new TranscriptValidationError(`Cue ${cueIndex + 1} has an invalid timestamp range.`);
    }
    if (previous && (cue.startMs < previous.startMs || cue.endMs < previous.endMs)) {
      throw new TranscriptValidationError(`Cue ${cueIndex + 1} is not in increasing timestamp order.`);
    }
  }
  return cues;
};

export const parseTranscript = (content: string): TranscriptSection[] => {
  if (typeof content !== "string" || !content.trim()) {
    throw new TranscriptValidationError("Transcript content is required.");
  }
  const cues = parseCues(content);
  const sections: TranscriptSection[] = [];
  let current: TranscriptCue[] = [];

  const flush = () => {
    if (!current.length) return;
    const uniqueText: string[] = [];
    for (const cue of current) {
      if (uniqueText[uniqueText.length - 1] !== cue.text) uniqueText.push(cue.text);
    }
    const first = current[0];
    const last = current[current.length - 1];
    if (first && last) {
      sections.push({
        id: `section-${sections.length + 1}`,
        sequence: sections.length + 1,
        startMs: first.startMs,
        endMs: last.endMs,
        text: uniqueText.join(" ").replace(/\s+/g, " ").trim(),
      });
    }
    current = [];
  };

  for (const cue of cues) {
    const first = current[0];
    const last = current[current.length - 1];
    const gap = last ? cue.startMs - last.endMs : 0;
    const projectedDuration = first ? cue.endMs - first.startMs : 0;
    const currentDuration = first && last ? last.endMs - first.startMs : 0;
    if (current.length && (gap > 5_000 || (currentDuration >= 60_000 && projectedDuration > 120_000))) {
      flush();
    }
    current.push(cue);
  }
  flush();
  return sections;
};
