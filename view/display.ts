import { isAnchored, type Change, type Paragraph, type Snapshot } from "../shared/document.ts";
import { paragraphSummary, styleSummary } from "../shared/operations.ts";

const HEADING_LEVELS: Record<string, number> = { TITLE: 1, HEADING_1: 1, HEADING_2: 2, HEADING_3: 3 };

export interface DocHeading {
  tabId: string;
  tabTitle: string;
  blockId: string;
  text: string;
  level: number;
}

export function headingsOf(snapshot: Snapshot): DocHeading[] {
  const headings: DocHeading[] = [];
  for (const tab of snapshot.tabs) {
    for (const block of tab.blocks) {
      if (block.kind !== "paragraph") continue;
      const level = HEADING_LEVELS[block.style];
      const text = block.text.trim();
      if (level && text) headings.push({ tabId: tab.id, tabTitle: tab.title, blockId: block.id, text, level });
    }
  }
  return headings;
}

/** The nearest heading above a paragraph in its tab, or the tab's title in a multi-tab doc. */
export function locationOfBlock(snapshot: Snapshot, blockId: string): string | null {
  for (const tab of snapshot.tabs) {
    let heading: string | null = null;
    for (const block of tab.blocks) {
      if (block.id === blockId) {
        if (heading) return snapshot.tabs.length > 1 ? `${tab.title} · ${heading}` : heading;
        return snapshot.tabs.length > 1 ? tab.title : null;
      }
      if (block.kind === "paragraph" && HEADING_LEVELS[block.style] && block.text.trim()) {
        heading = block.text.trim();
      }
    }
  }
  return null;
}

const clip = (text: string, max = 64) => {
  const flat = text.replace(/\n/g, " ↵ ");
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

export interface ChangeDisplay {
  /** Human context shown in the card header (e.g. heading name, thread quote, or suggestion author). */
  place: string | null;
  /** Miniature inline diff for text edits, when clearer than prose. */
  diff?: { before?: string; after?: string };
  /** Plain-language summary without raw paragraph/thread/suggestion IDs when context is known. */
  text: string;
}

export function displayOfChange(snapshot: Snapshot, change: Change): ChangeDisplay {
  const place = isAnchored(change) ? locationOfBlock(snapshot, change.anchor.block) : null;
  switch (change.kind) {
    case "replace":
      return {
        place,
        diff: { before: clip(change.anchor.quote, 48), after: clip(change.text, 48) },
        text: `Replace “${clip(change.anchor.quote)}” with “${clip(change.text)}”`,
      };
    case "delete":
      return {
        place,
        diff: { before: clip(change.anchor.quote, 64) },
        text: `Delete “${clip(change.anchor.quote)}”`,
      };
    case "insert":
      if (!change.anchor.quote) {
        return {
          place,
          diff: { after: clip(change.text, 64) },
          text: `Write “${clip(change.text)}”`,
        };
      }
      return {
        place,
        diff: { after: clip(change.text, 64) },
        text: `Insert “${clip(change.text)}” ${change.where} “${clip(change.anchor.quote, 36)}”`,
      };
    case "format":
      return {
        place,
        text: `Make “${clip(change.anchor.quote, 48)}” ${styleSummary(change.style)}`,
      };
    case "paragraph": {
      const target = snapshot.tabs
        .flatMap((tab) => tab.blocks)
        .find((block): block is Paragraph => block.kind === "paragraph" && block.id === change.anchor.block);
      const snippet = target?.text.trim() ? `“${clip(target.text.trim(), 36)}”` : change.anchor.block;
      return {
        place,
        text: `Make ${snippet} ${paragraphSummary(change)}`,
      };
    }
    case "comment":
      return {
        place,
        text: `Comment on “${clip(change.anchor.quote, 36)}”: “${clip(change.text)}”`,
      };
    case "reply": {
      const thread = snapshot.threads.find((candidate) => candidate.id === change.thread);
      const suggestion = snapshot.suggestions.find((candidate) => candidate.id === change.thread);
      const target = thread?.quote
        ? `on “${clip(thread.quote, 32)}”`
        : suggestion
          ? `on ${suggestion.author}'s suggestion`
          : `to ${change.thread}`;
      return {
        place: `Reply ${target}`,
        text: `“${clip(change.text, 80)}”${change.resolve ? " (and resolve)" : ""}`,
      };
    }
    case "resolve": {
      const thread = snapshot.threads.find((candidate) => candidate.id === change.thread);
      return {
        place: thread?.quote ? `on “${clip(thread.quote, 32)}”` : null,
        text: thread?.quote ? `Resolve comment on “${clip(thread.quote, 44)}”` : `Resolve thread ${change.thread}`,
      };
    }
    case "accept":
    case "reject": {
      const suggestion = snapshot.suggestions.find((candidate) => candidate.id === change.suggestion);
      const verb = change.kind === "accept" ? "Accept" : "Reject";
      return {
        place: suggestion ? `${suggestion.author}'s suggestion` : null,
        text: suggestion ? `${verb}: ${clip(suggestion.summary, 64)}` : `${verb} suggestion ${change.suggestion}`,
      };
    }
  }
}

/** Pending reply changes waiting to be sent on a comment thread or suggestion. */
export function pendingRepliesOn(changes: Change[], target: string): Change[] {
  return changes.filter((change) => change.kind === "reply" && change.thread === target);
}

/** Which change stays open after dropping `droppedId`: the next one, else the previous, else null. */
export function nextAfterDrop(changes: { id: string }[], droppedId: string): string | null {
  const at = changes.findIndex(({ id }) => id === droppedId);
  if (at === -1 || changes.length <= 1) return null;
  return (changes[at + 1] ?? changes[at - 1])!.id;
}

/** How stale the snapshot is: time of day if pulled today, else date (or yesterday) + time. */
export function formatReadAt(pulledAt: number, now = Date.now()): string {
  const then = new Date(pulledAt);
  const current = new Date(now);
  const time = then.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOfDay(current) - startOfDay(then)) / 86_400_000);
  if (days <= 0) return `read ${time}`;
  if (days === 1) return `read yesterday ${time}`;
  const date = then.toLocaleDateString([], { month: "short", day: "numeric" });
  return `read ${date}`;
}
