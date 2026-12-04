import { describe, expect, test } from "bun:test";
import type { AppAuthor } from "../mirador/api.ts";
import { snapshotOf, type GoogleDocument } from "../shared/convert.ts";
import { checkedDocument, type GoogleDoc } from "../shared/document.ts";
import { applyOperation, boxOperations } from "../shared/operations.ts";
import { displayOfChange, formatReadAt, headingsOf, locationOfBlock, nextAfterDrop, pendingRepliesOn } from "../view/display.ts";
import fixture from "./fixtures/launch-plan.json";

const URL = "https://docs.google.com/document/d/1testDocumentIdForMiradorGoogleDocs/edit";
const agent: AppAuthor = { kind: "agent", conversationId: "c1", turnSeq: 1 };
const you: AppAuthor = { kind: "you" };

const snap = () => snapshotOf(fixture as unknown as GoogleDocument, "ana@example.com", Date.UTC(2026, 9, 25, 12, 0));
const linked = (): GoogleDoc => ({ ...checkedDocument({ url: URL }), snapshot: snap() });

describe("human-readable change display and navigation helpers", () => {
  test("extracts headings and resolves the nearest heading and tab for a block", () => {
    const read = snap();
    expect(headingsOf(read)).toEqual([{ tabId: "t.0", tabTitle: "Plan", blockId: "p1", text: "Launch plan", level: 1 }]);
    expect(locationOfBlock(read, "p2")).toBe("Plan · Launch plan");
    expect(locationOfBlock(read, "p6")).toBe("Notes");
  });

  test("formats pending changes with human context instead of raw paragraph, thread or suggestion IDs", () => {
    const read = snap();
    const doc = [
      [{ op: "replace", block: "p2", quote: "by Q3", with: "by October" }, agent] as const,
      [{ op: "reply", thread: "doco.thread1", text: "Spring launch!", resolve: true }, agent] as const,
      [{ op: "accept", suggestion: "suggest.a" }, you] as const,
      [{ op: "paragraph", block: "p4", style: "HEADING_2" }, agent] as const,
    ].reduce((current, [op, author]) => applyOperation(current, op, author).document, linked());

    const [replace, reply, accept, paragraph] = doc.changes.map((change) => displayOfChange(read, change));
    expect(replace).toEqual({
      place: "Plan · Launch plan",
      diff: { before: "by Q3", after: "by October" },
      text: "Replace “by Q3” with “by October”",
    });
    expect(reply).toEqual({
      place: "Reply on “launch”",
      text: "“Spring launch!” (and resolve)",
    });
    expect(accept).toEqual({
      place: "Ben's suggestion",
      text: "Accept: Replace: “5k” with “10k”",
    });
    expect(paragraph?.text).toBe("Make “We ship by Q3 and review by Q3.” Heading 2");
    expect(pendingRepliesOn(doc.changes, "doco.thread1").map(({ id }) => id)).toEqual(["c2"]);
  });

  test("nextAfterDrop picks the next change, else the previous, else null", () => {
    const list = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
    expect(nextAfterDrop(list, "c1")).toBe("c2");
    expect(nextAfterDrop(list, "c2")).toBe("c3");
    expect(nextAfterDrop(list, "c3")).toBe("c2");
    expect(nextAfterDrop([{ id: "c1" }], "c1")).toBeNull();
    expect(nextAfterDrop(list, "c9")).toBeNull();
  });

  test("formatReadAt shows time today, yesterday when one day old, and date when older", () => {
    const now = new Date(2026, 10, 25, 14, 30).getTime();
    const today = new Date(2026, 10, 25, 10, 15).getTime();
    const yesterday = new Date(2026, 10, 24, 18, 0).getTime();
    const older = new Date(2026, 10, 10, 9, 0).getTime();
    expect(formatReadAt(today, now)).toMatch(/^read \d/);
    expect(formatReadAt(yesterday, now)).toStartWith("read yesterday ");
    expect(formatReadAt(older, now)).not.toContain("yesterday");
    expect(formatReadAt(older, now)).toStartWith("read ");
  });

  test("boxOperations supports underline and strikethrough toggles", () => {
    const stretch = { block: "p2", at: 4, quote: "launch" };
    expect(boxOperations(linked(), [stretch], { toggle: "underline" })).toEqual({
      operations: [{ op: "format", ...stretch, underline: true }],
    });
    expect(boxOperations(linked(), [stretch], { toggle: "strikethrough" })).toEqual({
      operations: [{ op: "format", ...stretch, strikethrough: true }],
    });
  });
});
