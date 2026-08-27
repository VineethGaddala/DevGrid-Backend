import test from "node:test";
import assert from "node:assert/strict";
import { parseTranscript, TranscriptValidationError } from "./transcriptParser";

test("parseTranscript cleans VTT cues and splits at gaps over five seconds", () => {
  const sections = parseTranscript(`WEBVTT

00:00:00.000 --> 00:00:40.000
<v Teacher>Node.js runs JavaScript outside the browser.</v>

00:00:40.000 --> 00:01:10.000
Express adds routes &amp; middleware.

00:01:20.000 --> 00:02:10.000
PostgreSQL stores relational data.
`);
  assert.equal(sections.length, 2);
  assert.deepEqual(sections[0], {
    id: "section-1",
    sequence: 1,
    startMs: 0,
    endMs: 70_000,
    text: "Node.js runs JavaScript outside the browser. Express adds routes & middleware.",
  });
  assert.equal(sections[1]?.startMs, 80_000);
});

test("parseTranscript accepts SRT timestamps and rejects untimestamped text", () => {
  const sections = parseTranscript(`1
00:00:00,000 --> 00:00:10,000
Hello world
`);
  assert.equal(sections[0]?.text, "Hello world");
  assert.throws(() => parseTranscript("plain transcript without cues"), TranscriptValidationError);
});

test("parseTranscript rejects decreasing timestamp ranges", () => {
  assert.throws(() => parseTranscript(`WEBVTT

00:00:10.000 --> 00:00:20.000
Later

00:00:05.000 --> 00:00:08.000
Earlier
`), /increasing timestamp order/);
});
