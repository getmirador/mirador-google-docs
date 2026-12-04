import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AppDocumentState } from "../mirador/api.ts";
import { findParagraph, type Change, type GoogleDoc, type GoogleSuggestion, type List, type ParagraphStyle, type Post, type Snapshot, type TextStyle, type Thread } from "../shared/document.ts";
import { boxOperations, changeSummary, changesText, formatOf, pendingDecisionOn, shownParagraph, shownStyled, type BoxRequest } from "../shared/operations.ts";
import { SIGN_IN, signingInFixes } from "../shared/sign-in.ts";
import { writtenChange } from "../shared/write.ts";
import { displayOfChange, formatReadAt, headingsOf, nextAfterDrop, pendingRepliesOn, type DocHeading } from "./display.ts";
import { Doc, selectionIn, type FormatShortcut, type Selected, type SelectedPart } from "./Doc.tsx";

const mirador = () => window.mirador;

/** A phone or a tablet: the doc reads first and types after Edit, and its boxes sit at the bottom, clear of the keyboard and the selection handles. */
const touchScreen = matchMedia("(pointer: coarse)").matches;

/** Whether the view is as narrow as a compact canvas panel or a phone. */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const follow = () => setNarrow(query.matches);
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);
  return narrow;
}

const NARROW = "(max-width: 720px)";

/** How much of the page the on-screen keyboard covers: Chrome and iOS keep the page's height and shrink only what shows of it. */
function useKeyboardHeight() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!touchScreen || !viewport) return;
    const measure = () => window.document.documentElement.style.setProperty("--keyboard", `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`);
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
    };
  }, []);
}

/** Places a floating popover inside the doc column, flipping above the anchor when near the viewport bottom. */
function popoverCoords(rect: DOMRect, docArea: RefObject<HTMLDivElement | null>, width: number, estimatedHeight: number, gap = 6): { top: number; left: number } {
  const docRect = docArea.current?.getBoundingClientRect();
  const minLeft = docRect ? Math.max(8, docRect.left + window.scrollX) : 8;
  const maxRight = docRect ? Math.min(window.innerWidth - 8, docRect.right + window.scrollX) : window.innerWidth - 8;
  const maxLeft = Math.max(minLeft, maxRight - width);
  const left = Math.max(minLeft, Math.min(rect.left + window.scrollX, maxLeft));
  const fitsBelow = rect.bottom + gap + estimatedHeight <= window.innerHeight - 12;
  const fitsAbove = rect.top - gap - estimatedHeight >= 60;
  const top = fitsBelow || !fitsAbove ? rect.bottom + window.scrollY + gap : rect.top + window.scrollY - gap - estimatedHeight;
  return { top: Math.max(8, top), left };
}

const SignInButton = ({ disabled = false }: { disabled?: boolean }) => (
  <button disabled={disabled} onClick={() => mirador().run("sign-in")}>
    {SIGN_IN}
  </button>
);

const ReadButton = ({ disabled, again }: { disabled: boolean; again: boolean }) => (
  <button className={again ? undefined : "primary"} disabled={disabled} onClick={() => mirador().run("pull")}>
    {again ? "Read again" : "Read the doc"}
  </button>
);

function TaskLine({
  state,
  dismissedRunId,
  onDismiss,
}: {
  state: AppDocumentState<GoogleDoc>;
  dismissedRunId: number | null;
  onDismiss(runId: number): void;
}) {
  const { task, problem } = state;
  if (problem) return <p className="problem">The file can't be read: {problem}</p>;
  if (!task) return null;
  if (task.state !== "running" && task.runId === dismissedRunId) return null;
  if (task.state === "running")
    return (
      <div className="task running">
        <div className="task-row">
          <span>{task.text ?? task.title}…</span>
          <button onClick={() => mirador().stopTask()}>Stop</button>
        </div>
        <div className="progress-track" role="progressbar" aria-valuenow={task.done !== null ? Math.round(task.done * 100) : undefined}>
          <div className={task.done !== null ? "progress-fill" : "progress-fill indeterminate"} style={task.done !== null ? { width: `${Math.round(task.done * 100)}%` } : undefined} />
        </div>
      </div>
    );
  const dismiss = (
    <button className="dismiss" aria-label="Dismiss" onClick={() => onDismiss(task.runId)}>
      ×
    </button>
  );
  if (task.state === "failed" && task.name === "push" && task.author.kind === "agent")
    return (
      <div className="task-banner">
        <p className="task">The agent asked to send the changes. Look them over, then press Send.</p>
        {dismiss}
      </div>
    );
  if (task.state === "failed")
    return (
      <div className="task-banner problem-banner">
        <p className="problem">
          {task.problem}
          {state.document.snapshot && signingInFixes(task.problem ?? "") && (
            <>
              {" "}
              <SignInButton />
            </>
          )}
        </p>
        {dismiss}
      </div>
    );
  if (task.state === "done")
    return (
      <div className="task-banner">
        <p className="task done">{task.summary}</p>
        {dismiss}
      </div>
    );
  return (
    <div className="task-banner">
      <p className="task">{task.title}: stopped.</p>
      {dismiss}
    </div>
  );
}

/** Before the doc is read, what reading it needs is in sight, not in the ⋮ menu. */
function LinkForm({ busy, onLink }: { busy: boolean; onLink(url: string): void }) {
  const [url, setUrl] = useState("");
  const submit = () => {
    const trimmed = url.trim();
    if (trimmed) onLink(trimmed);
  };
  return (
    <div className="empty">
      <p>No doc yet. Paste a Google Docs address, or ask the agent to open one.</p>
      <div className="row">
        <input
          aria-label="Google Docs address"
          placeholder="https://docs.google.com/document/d/…"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && url.trim()) submit();
          }}
        />
        <button className="primary" disabled={!url.trim() || busy} onClick={submit}>
          Link
        </button>
      </div>
      <div className="row">
        <SignInButton disabled={busy} />
      </div>
    </div>
  );
}

function Unread({ url, busy }: { url: string; busy: boolean }) {
  return (
    <div className="empty">
      <p>Linked to {url}. Read the doc to see it here, with a signed-in Google account that can open it.</p>
      <div className="row">
        <ReadButton disabled={busy} again={false} />
        <SignInButton disabled={busy} />
      </div>
    </div>
  );
}

/** What every card of the sidebar shares: hovering it marks its text in the doc, and clicking it opens it and shows that text. */
interface CardProps {
  focused: boolean;
  open: boolean;
  onFocus(id: string | null): void;
  onOpen(id: string | null): void;
}

const cardClass = (kind: string, { focused, open }: CardProps, ...more: (string | false | undefined)[]) => [kind, focused && "focused", open && "open", ...more].filter(Boolean).join(" ");

const hoverProps = (id: string, { onFocus }: CardProps) => ({ onMouseEnter: () => onFocus(id), onMouseLeave: () => onFocus(null) });

function CardHead({ id, card, children }: { id: string; card: CardProps; children: React.ReactNode }) {
  return (
    <button className="card-head" aria-expanded={card.open} onClick={() => card.onOpen(card.open ? null : id)}>
      {children}
    </button>
  );
}

const goesInDirectly = (document: GoogleDoc, change: Change) => document.directEdits && change.by === "you" && (changesText(change) || change.kind === "paragraph");

function ApprovalButtons({ change, onDrop }: { change: Change; onDrop?(id: string): void }) {
  return (
    <div className="row">
      {change.approved ? (
        <button onClick={() => mirador().apply({ op: "unapprove", change: change.id })}>Undo approval</button>
      ) : (
        <button className="primary" onClick={() => mirador().apply({ op: "approve", change: change.id })}>
          Approve
        </button>
      )}
      <button onClick={() => (onDrop ? onDrop(change.id) : mirador().apply({ op: "drop", change: change.id }))}>Drop</button>
    </div>
  );
}

function ChangeCard({
  change,
  snapshot,
  direct,
  onDrop,
  ...card
}: {
  change: Change;
  snapshot: Snapshot;
  direct: boolean;
  onDrop(id: string): void;
} & CardProps) {
  const by = change.by === "you" ? "You" : "Agent";
  const shown = displayOfChange(snapshot, change);
  return (
    <li className={cardClass("change", card, change.approved && "approved", change.note && "stuck")} data-change={change.id} {...hoverProps(change.id, card)}>
      <CardHead id={change.id} card={card}>
        <div className="who">
          <span>
            {change.id} · {by}
          </span>
          {shown.place && <span className="place one-line">{shown.place}</span>}
          {change.approved && <span className="badge">Approved</span>}
          {direct && <span className="badge direct">Goes in directly</span>}
        </div>
        {shown.diff ? (
          <div className={card.open ? "what card-diff" : "what card-diff clamped"}>
            {shown.diff.before && <span className="mini-del">{shown.diff.before}</span>}
            {shown.diff.after && <span className="mini-ins">{shown.diff.after}</span>}
          </div>
        ) : (
          <div className={card.open ? "what" : "what clamped"}>{shown.text}</div>
        )}
      </CardHead>
      {change.note && <div className="note">Can't be sent: {change.note}</div>}
      <ApprovalButtons change={change} onDrop={onDrop} />
    </li>
  );
}

/** A comment thread or a suggestion in the doc, as a reply is written to it. */
interface Discussion {
  id: string;
  /** What it is about, for the agent: a comment thread on a quote, or a suggestion's summary. */
  about: string;
  posts: Post[];
  resolvable: boolean;
}

const discussionOfThread = (thread: Thread): Discussion => ({ id: thread.id, about: `comment thread ${thread.id}${thread.quote ? ` on “${thread.quote}”` : ""}`, posts: thread.posts, resolvable: true });

const discussionOfSuggestion = (suggestion: GoogleSuggestion): Discussion => ({ id: suggestion.id, about: `${suggestion.author}'s suggestion ${suggestion.id} (${suggestion.summary})`, posts: suggestion.posts, resolvable: false });

/** What the agent hears when the user asks it to reply to a thread or a suggestion, saying what the reply should get across. */
export function replyRequest(discussion: Discussion, words: string) {
  const posts = discussion.posts.filter(({ content }) => content).map((post) => `- ${post.author}: “${post.content}”`);
  const example = { op: "reply", thread: discussion.id, text: "…", ...(discussion.resolvable && { resolve: false }) };
  return [
    `Write a reply to ${discussion.about}:`,
    ...posts,
    `What the reply should say: ${words.trim()}`,
    `Propose it with apply, e.g. ${JSON.stringify(example)}${discussion.resolvable ? " (resolve: true if it settles the thread)" : ""}; I approve it in the view before it goes to the doc.`,
  ].join("\n");
}

type Replying = { by: "you" | "agent"; text: string } | null;

/** The reply buttons of a thread or a suggestion, and the box for writing one or for telling the agent what to write. */
function ReplyArea({ discussion, actions }: { discussion: Discussion; actions: React.ReactNode }) {
  const [replying, setReplying] = useState<Replying>(null);
  const [asked, setAsked] = useState(false);
  const words = replying?.text.trim() ?? "";
  const reply = (resolve: boolean) => {
    mirador().apply({ op: "reply", thread: discussion.id, text: replying!.text, ...(resolve && { resolve }) });
    setReplying(null);
  };
  const askTheAgent = async () => {
    await mirador().prompt(replyRequest(discussion, replying!.text));
    setReplying(null);
    setAsked(true);
  };
  if (replying === null)
    return (
      <>
        {asked && <div className="quiet">Asked the agent; its reply shows in To send.</div>}
        <div className="row">
          <button onClick={() => setReplying({ by: "you", text: "" })}>Reply</button>
          <button onClick={() => setReplying({ by: "agent", text: "" })}>Ask the agent to reply</button>
          {actions}
        </div>
      </>
    );
  return (
    <div className="reply">
      <textarea
        aria-label={replying.by === "you" ? "Reply" : "What should the reply say?"}
        placeholder={replying.by === "agent" ? "What should the reply say? The agent writes it." : "Write a reply… (⌘↵ to send)"}
        autoFocus
        value={replying.text}
        onChange={(event) => setReplying({ ...replying, text: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Escape") setReplying(null);
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && words) {
            event.preventDefault();
            if (replying.by === "you") reply(false);
            else void askTheAgent();
          }
        }}
      />
      <div className="row">
        {replying.by === "you" ? (
          <>
            <button className="primary" disabled={!words} onClick={() => reply(false)}>
              Reply
            </button>
            {discussion.resolvable && (
              <button disabled={!words} onClick={() => reply(true)}>
                Reply and resolve
              </button>
            )}
          </>
        ) : (
          <button className="primary" disabled={!words} onClick={askTheAgent}>
            Ask the agent
          </button>
        )}
        <button onClick={() => setReplying(null)}>Cancel</button>
      </div>
    </div>
  );
}

const Posts = ({ posts }: { posts: Post[] }) =>
  posts.map((post, index) => (
    <div key={index} className="post">
      <b>{post.author}</b> {post.content || (post.action === "resolve" ? "resolved it" : post.action === "reopen" ? "reopened it" : "")}
    </div>
  ));

const repliesNote = (replies: number) => (replies === 0 ? "" : ` · ${replies} ${replies === 1 ? "reply" : "replies"}`);

function ThreadCard({
  thread,
  decision,
  queuedReplies,
  ...card
}: {
  thread: Thread;
  decision: Change | undefined;
  queuedReplies: Change[];
} & CardProps) {
  const [first] = thread.posts;
  return (
    <li className={cardClass("thread", card, thread.status)} data-thread={thread.id} {...hoverProps(thread.id, card)}>
      <CardHead id={thread.id} card={card}>
        {thread.quote && <div className="quote one-line">“{thread.quote}”</div>}
        {!card.open && first && (
          <div className="one-line">
            <b>{first.author}</b> {first.content}
            <span className="quiet">{repliesNote(thread.posts.length - 1)}</span>
          </div>
        )}
        {!card.open && queuedReplies.length > 0 && <div className="decided">Reply waiting in {queuedReplies.map(({ id }) => id).join(", ")}</div>}
      </CardHead>
      {card.open && (
        <>
          <Posts posts={thread.posts} />
          {queuedReplies.map((reply) => (
            <div key={reply.id} className="decided">
              {reply.by === "agent" ? "Agent reply" : "Reply"} waiting in {reply.id}
              {!reply.approved && " (needs approval)"}
            </div>
          ))}
          {thread.status === "resolved" ? (
            <div className="badge">Resolved</div>
          ) : (
            <ReplyArea discussion={discussionOfThread(thread)} actions={decision ? <span className="decided">Resolved in {decision.id}, not sent yet</span> : <button onClick={() => mirador().apply({ op: "resolve", thread: thread.id })}>Resolve</button>} />
          )}
        </>
      )}
    </li>
  );
}

function SuggestionCard({
  suggestion,
  decision,
  queuedReplies,
  ...card
}: {
  suggestion: GoogleSuggestion;
  decision: Change | undefined;
  queuedReplies: Change[];
} & CardProps) {
  const decide = (op: "accept" | "reject") => mirador().apply({ op, suggestion: suggestion.id });
  const decisionText = decision
    ? `${decision.by === "agent" && !decision.approved ? "Agent proposed " : ""}${decision.kind === "accept" ? (decision.by === "agent" && !decision.approved ? "accepting" : "Accepted") : decision.by === "agent" && !decision.approved ? "rejecting" : "Rejected"} in ${decision.id}${decision.approved ? ", not sent yet" : ""}`
    : null;
  return (
    <li className={cardClass("suggestion", card, decision?.approved && "resolved")} data-suggestion={suggestion.id} {...hoverProps(suggestion.id, card)}>
      <CardHead id={suggestion.id} card={card}>
        <div className="who">
          {suggestion.author}
          <span>{repliesNote(suggestion.posts.length)}</span>
        </div>
        <div className={card.open ? "what" : "what clamped"}>{suggestion.summary}</div>
        {!card.open && decisionText && <div className="decided">{decisionText}</div>}
      </CardHead>
      {card.open && (
        <>
          <Posts posts={suggestion.posts} />
          {queuedReplies.map((reply) => (
            <div key={reply.id} className="decided">
              {reply.by === "agent" ? "Agent reply" : "Reply"} waiting in {reply.id}
            </div>
          ))}
          <ReplyArea
            discussion={discussionOfSuggestion(suggestion)}
            actions={
              decision ? (
                <span className="decided">{decisionText}</span>
              ) : (
                <>
                  <button onClick={() => decide("accept")}>Accept</button>
                  <button onClick={() => decide("reject")}>Reject</button>
                </>
              )
            }
          />
        </>
      )}
    </li>
  );
}

const exampleReplace = ({ block, quote, at }: SelectedPart) => JSON.stringify({ op: "replace", block, quote, at, with: "…" });

/** What the agent hears when the user asks for a change to the text they selected. */
export function rewriteRequest(parts: SelectedPart[], words: string) {
  const approval = "I approve it in the view before it goes to the doc.";
  if (parts.length === 1) return `About “${parts[0].quote}” in ${parts[0].block}: ${words.trim()}\nPropose it with apply, e.g. ${exampleReplace(parts[0])}; ${approval}`;
  const first = parts[0];
  const last = parts[parts.length - 1];
  return [
    `About the text from ${first.block} through ${last.block}:`,
    ...parts.map(({ block, quote }) => `- ${block}: “${quote}”`),
    words.trim(),
    `Propose it with apply, one change per paragraph, e.g. ${exampleReplace(first)}; ${approval}`,
  ].join("\n");
}

const shortQuote = (parts: SelectedPart[]) => {
  const text = parts.map(({ quote }) => quote).join(" ¶ ");
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
};

/** One-click asks for what most selections end in. */
const QUICK_REWRITES = [
  { label: "Tighten", words: "Tighten this: say the same in fewer, plainer words." },
  { label: "Fix grammar", words: "Fix the grammar, spelling and punctuation; change nothing else." },
  { label: "More formal", words: "Make this more formal, keeping its meaning." },
  { label: "Shorter", words: "Make this shorter, keeping what matters." },
];

const PARAGRAPH_CHOICES: { label: string; op: { style: ParagraphStyle } | { list: List } }[] = [
  { label: "Normal text", op: { style: "NORMAL_TEXT" } },
  { label: "Title", op: { style: "TITLE" } },
  { label: "Subtitle", op: { style: "SUBTITLE" } },
  { label: "Heading 1", op: { style: "HEADING_1" } },
  { label: "Heading 2", op: { style: "HEADING_2" } },
  { label: "Heading 3", op: { style: "HEADING_3" } },
  { label: "Bulleted list", op: { list: "bulleted" } },
  { label: "Numbered list", op: { list: "numbered" } },
  { label: "No list", op: { list: "none" } },
];

const STYLE_CHOICE_LABELS: Partial<Record<ParagraphStyle, string>> = {
  NORMAL_TEXT: "Normal text",
  TITLE: "Title",
  SUBTITLE: "Subtitle",
  HEADING_1: "Heading 1",
  HEADING_2: "Heading 2",
  HEADING_3: "Heading 3",
};

/** The label of the selected paragraphs' shared style (or empty when mixed), so the dropdown shows what's active. */
function currentParagraphLabel(snapshot: Snapshot, changes: Change[], blocks: string[]): string {
  const states = [...new Set(blocks)].map((block) => shownParagraph(snapshot, changes, block)).filter((state): state is { style: string; list: List } => state !== null);
  if (!states.length) return "";
  const lists = new Set(states.map(({ list }) => list));
  if (lists.size === 1 && states[0]!.list !== "none") {
    return states[0]!.list === "numbered" ? "Numbered list" : "Bulleted list";
  }
  const styles = new Set(states.map(({ style }) => style));
  return styles.size === 1 ? (STYLE_CHOICE_LABELS[states[0]!.style as ParagraphStyle] ?? "") : "";
}

/** Leaves the paragraph the user is typing in, so it is drawn again with the change the box makes. */
const leaveTyping = () => (window.document.activeElement as HTMLElement | null)?.blur();

/** Makes what a box button asks for, or says why it can't be done; either way the box closes. */
function applyFromBox(document: GoogleDoc, parts: SelectedPart[], request: BoxRequest, onNotice: (notice: string | null) => void, onDone: () => void) {
  leaveTyping();
  const made = boxOperations(document, parts, request);
  if ("problem" in made) onNotice(made.problem);
  else {
    onNotice(null);
    for (const operation of made.operations) mirador().apply(operation);
  }
  onDone();
}

interface BoxActions {
  parts: SelectedPart[];
  document: GoogleDoc;
  onNotice(notice: string | null): void;
  onDone(): void;
}

/** Bold, italic, underline, strikethrough, a link and the paragraph's style for the selected text, as your own changes. */
function FormatRow({ parts, document, onNotice, onDone, onLinking }: BoxActions & { onLinking(): void }) {
  const snapshot = document.snapshot!;
  const shown = (style: TextStyle) => parts.every((part) => shownStyled(snapshot, document.changes, part, style));
  const make = (request: BoxRequest) => applyFromBox(document, parts, request, onNotice, onDone);
  const toggle = (name: "bold" | "italic" | "underline" | "strikethrough") => make({ toggle: name });
  const restyle = (label: string) => {
    const choice = PARAGRAPH_CHOICES.find((item) => item.label === label);
    if (choice) make({ paragraph: choice.op });
  };
  const activeStyle = currentParagraphLabel(snapshot, document.changes, parts.map(({ block }) => block));
  return (
    <div className="row format">
      <button className="bold" aria-label="Bold" title="Bold (⌘B)" aria-pressed={shown({ bold: true })} onClick={() => toggle("bold")}>
        B
      </button>
      <button className="italic" aria-label="Italic" title="Italic (⌘I)" aria-pressed={shown({ italic: true })} onClick={() => toggle("italic")}>
        I
      </button>
      <button className="underline" aria-label="Underline" title="Underline (⌘U)" aria-pressed={shown({ underline: true })} onClick={() => toggle("underline")}>
        U
      </button>
      <button className="strike" aria-label="Strikethrough" title="Strikethrough" aria-pressed={shown({ strikethrough: true })} onClick={() => toggle("strikethrough")}>
        S
      </button>
      <button title="Link (⌘K)" onClick={onLinking}>
        Link…
      </button>
      <select aria-label="Paragraph style" value={activeStyle} onChange={(event) => restyle(event.target.value)}>
        <option value="" disabled>
          Paragraph…
        </option>
        {PARAGRAPH_CHOICES.map(({ label }) => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The address the selected text links to, with a pending format of it made, when all of it links to one. */
function linkOf(snapshot: Snapshot, changes: Change[], parts: SelectedPart[]): string {
  const links = parts.flatMap((part) => {
    const pending = formatOf(snapshot, changes, part)?.style.link;
    if (pending !== undefined) return [pending ?? ""];
    const found = findParagraph(snapshot, part.block);
    return (found?.paragraph.runs ?? []).filter((run) => run.start < part.at + part.quote.length && part.at < run.start + run.text.length).map((run) => run.link ?? "");
  });
  return new Set(links).size === 1 ? links[0]! : "";
}

function TextLinkForm({ parts, document, onNotice, onDone }: BoxActions) {
  const current = linkOf(document.snapshot!, document.changes, parts);
  const [address, setAddress] = useState(current || "https://");
  const link = (to: string | null) => applyFromBox(document, parts, { link: to }, onNotice, onDone);
  const valid = /^(https?:|mailto:)\S+$/.test(address) && address !== "https://";
  return (
    <div className="selection-box-link">
      <input
        aria-label="Link to"
        type="url"
        autoFocus
        value={address}
        onChange={(event) => setAddress(event.target.value.trim())}
        onKeyDown={(event) => {
          if (event.key === "Escape") onDone();
          if (event.key === "Enter" && valid) link(address);
        }}
      />
      <div className="row">
        <button className="primary" disabled={!valid} onClick={() => link(address)}>
          Link
        </button>
        {current && <button onClick={() => link(null)}>Remove link</button>}
        <button onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

type SelectionMode = "compact" | "ask" | "comment" | "link";

function SelectionBox({
  selected,
  initialMode = "compact",
  document,
  docArea,
  onNotice,
  onDone,
}: {
  selected: Selected;
  initialMode?: SelectionMode;
  docArea: RefObject<HTMLDivElement | null>;
} & Omit<BoxActions, "parts">) {
  const [mode, setMode] = useState<SelectionMode>(initialMode);
  const [words, setWords] = useState("");
  const [sent, setSent] = useState(false);
  const { parts } = selected;
  const oneParagraph = parts.length === 1;
  const estimatedHeight = mode === "compact" ? 115 : mode === "link" ? 96 : 185;
  const box = touchScreen ? undefined : popoverCoords(selected.rect, docArea, 340, estimatedHeight, 6);
  const askFor = async (request: string) => {
    setSent(true);
    await mirador().prompt(rewriteRequest(parts, request));
    onDone();
  };
  const ask = () => askFor(words);
  const comment = () => {
    const [{ block, quote, at }] = parts;
    mirador().apply({ op: "comment", block, quote, at, text: words.trim() });
    onDone();
  };
  if (mode === "link")
    return (
      <div className="selection-box" style={box} role="dialog" aria-label="Selected text" onPointerDown={(event) => event.stopPropagation()}>
        <TextLinkForm parts={parts} document={document} onNotice={onNotice} onDone={onDone} />
      </div>
    );
  if (mode === "compact")
    return (
      <div className="selection-box compact" style={box} role="dialog" aria-label="Selected text" onPointerDown={(event) => event.stopPropagation()}>
        <FormatRow parts={parts} document={document} onNotice={onNotice} onDone={onDone} onLinking={() => setMode("link")} />
        <div className="row">
          <button onClick={() => setMode("ask")}>Ask the agent…</button>
          <button disabled={!oneParagraph} title={oneParagraph ? undefined : "A comment goes on text in one paragraph."} onClick={() => setMode("comment")}>
            Comment…
          </button>
        </div>
        <div className="row chips">
          {QUICK_REWRITES.map(({ label, words }) => (
            <button key={label} className="chip" disabled={sent} onClick={() => askFor(words)}>
              {label}
            </button>
          ))}
        </div>
      </div>
    );
  const commenting = mode === "comment";
  return (
    <div className="selection-box" style={box} role="dialog" aria-label="Selected text" onPointerDown={(event) => event.stopPropagation()}>
      <div className="quote">“{shortQuote(parts)}”</div>
      <textarea
        aria-label={commenting ? "Add a comment" : "What should change here?"}
        placeholder={commenting ? "Write a comment… (⌘↵ to add)" : "What should change here? (⌘↵ to ask)"}
        autoFocus
        value={words}
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onDone();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && words.trim()) {
            event.preventDefault();
            if (commenting && oneParagraph) comment();
            else void ask();
          }
        }}
      />
      <div className="row">
        {commenting ? (
          <>
            <button className="primary" disabled={!words.trim() || !oneParagraph} onClick={comment}>
              Comment
            </button>
            <button disabled={!words.trim() || sent} onClick={ask}>
              Ask the agent
            </button>
          </>
        ) : (
          <>
            <button className="primary" disabled={!words.trim() || sent} onClick={ask}>
              Ask the agent
            </button>
            <button disabled={!words.trim() || !oneParagraph} onClick={comment}>
              Comment
            </button>
          </>
        )}
        <button onClick={onDone}>Cancel</button>
      </div>
      {!oneParagraph && <div className="quiet">A comment goes on text in one paragraph.</div>}
    </div>
  );
}

/** The change `by` steps from the open one, round the list; from none, the first or the last. */
function steppedTo(changes: Change[], open: string | null, by: number) {
  const at = changes.findIndex(({ id }) => id === open);
  return changes[at === -1 ? (by > 0 ? 0 : changes.length - 1) : (at + by + changes.length) % changes.length]!.id;
}

const typingInAField = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/** Steps through the pending changes one at a time, opening each and showing its text, as a review does. */
function Stepper({ changes, open, onOpen }: { changes: Change[]; open: string | null; onOpen(id: string): void }) {
  const at = changes.findIndex(({ id }) => id === open);
  const step = (by: number) => onOpen(steppedTo(changes, open, by));
  return (
    <div className="stepper row">
      <button aria-label="Previous change" onClick={() => step(-1)}>
        ‹
      </button>
      <span className="quiet">{at === -1 ? `${changes.length} to review` : `${changes[at]!.id} · ${at + 1} of ${changes.length}`}</span>
      <button aria-label="Next change" onClick={() => step(1)}>
        ›
      </button>
    </div>
  );
}

type AuthorFilter = "all" | Change["by"];

const bothAuthors = (changes: Change[]) => changes.some(({ by }) => by === "agent") && changes.some(({ by }) => by === "you");

/** Narrows To send to the agent's changes or the user's, once it holds both. */
function AuthorFilterRow({ changes, author, onAuthor }: { changes: Change[]; author: AuthorFilter; onAuthor(author: AuthorFilter): void }) {
  if (!bothAuthors(changes)) return null;
  const theAgents = changes.filter(({ by }) => by === "agent").length;
  const options: { id: AuthorFilter; title: string; count: number }[] = [
    { id: "all", title: "All", count: changes.length },
    { id: "agent", title: "Agent", count: theAgents },
    { id: "you", title: "You", count: changes.length - theAgents },
  ];
  return (
    <div className="author-filter row" role="group" aria-label="Show changes by">
      {options.map(({ id, title, count }) => (
        <button key={id} aria-pressed={author === id} onClick={() => onAuthor(id)}>
          {title} <span className="count">{count}</span>
        </button>
      ))}
    </div>
  );
}

type SidebarTab = "changes" | "comments" | "suggestions";

interface SidebarProps {
  document: GoogleDoc & { snapshot: Snapshot };
  focused: string | null;
  open: string | null;
  onFocus(id: string | null): void;
  onOpen(id: string | null): void;
  onDrop(id: string): void;
  /** On a phone, or in a narrow panel, the list folds to one bar and opens as a sheet. */
  compact: boolean;
}

function Sidebar({ document, focused, open, onFocus, onOpen, onDrop, compact }: SidebarProps) {
  const { snapshot, changes } = document;
  const approved = changes.filter((change) => change.approved).length;
  const [chosenAuthor, setAuthor] = useState<AuthorFilter>("all");
  const author = bothAuthors(changes) ? chosenAuthor : "all";
  const shown = author === "all" ? changes : changes.filter(({ by }) => by === author);
  const waitingShown = shown.filter((change) => !change.approved).map(({ id }) => id);
  const approveShown = () => mirador().apply(author === "all" ? { op: "approve-all" } : { op: "approve", changes: waitingShown });
  const openThreads = snapshot.threads.filter((thread) => thread.status !== "resolved");
  const resolvedThreads = snapshot.threads.filter((thread) => thread.status === "resolved");
  /** Suggestions without a user-approved decision stay in the active inbox; user-decided ones tuck under Show decided. */
  const activeSuggestions = snapshot.suggestions.filter((suggestion) => {
    const decision = pendingDecisionOn(changes, suggestion.id);
    return !decision || !decision.approved;
  });
  const decidedSuggestions = snapshot.suggestions.filter((suggestion) => {
    const decision = pendingDecisionOn(changes, suggestion.id);
    return Boolean(decision?.approved);
  });
  const [chosen, setChosen] = useState<SidebarTab | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [showDecided, setShowDecided] = useState(false);
  /** Folded, the list leaves the doc the room: its counts and Send stay. */
  const [folded, setFolded] = useState(compact);
  useEffect(() => setFolded(compact), [compact]);
  const stepping = useRef(false);
  const stepTo = (id: string) => {
    stepping.current = id !== open;
    onOpen(id);
  };
  const choose = (id: SidebarTab) => {
    setFolded(compact && tab === id && !folded);
    setChosen(id);
  };
  /** The changes the user has had To send open for; the agent's others are new to them. */
  const [seen, setSeen] = useState(() => new Set(changes.map(({ id }) => id)));
  const tabOf = (id: string): SidebarTab | null =>
    changes.some((change) => change.id === id) ? "changes" : snapshot.threads.some((thread) => thread.id === id) ? "comments" : snapshot.suggestions.some((suggestion) => suggestion.id === id) ? "suggestions" : null;
  useEffect(() => {
    const targetTab = open && tabOf(open);
    if (targetTab) setChosen(targetTab);
    if (targetTab && !stepping.current && !typingInAParagraph()) setFolded(false);
    stepping.current = false;
    if (open && resolvedThreads.some((thread) => thread.id === open)) setShowResolved(true);
    if (open && decidedSuggestions.some((suggestion) => suggestion.id === open)) setShowDecided(true);
  }, [open]);
  const tab: SidebarTab = chosen ?? (changes.length ? "changes" : openThreads.length || !activeSuggestions.length ? "comments" : "suggestions");
  useEffect(() => {
    if (tab === "changes" && changes.some(({ id }) => !seen.has(id))) setSeen(new Set([...seen, ...changes.map(({ id }) => id)]));
  }, [tab, changes]);
  const newFromTheAgent = changes.filter(({ id, by }) => by === "agent" && !seen.has(id)).length;
  const card = (id: string): CardProps => ({ focused: focused === id, open: open === id, onFocus, onOpen });
  const tabs: { id: SidebarTab; title: string; count: number }[] = [
    { id: "changes", title: "To send", count: changes.length },
    { id: "comments", title: "Comments", count: openThreads.length },
    { id: "suggestions", title: "Suggestions", count: activeSuggestions.length },
  ];
  const threadCard = (thread: Thread) => (
    <ThreadCard key={thread.id} thread={thread} decision={pendingDecisionOn(changes, thread.id)} queuedReplies={pendingRepliesOn(changes, thread.id)} {...card(thread.id)} />
  );
  const suggestionCard = (suggestion: GoogleSuggestion) => (
    <SuggestionCard key={suggestion.id} suggestion={suggestion} decision={pendingDecisionOn(changes, suggestion.id)} queuedReplies={pendingRepliesOn(changes, suggestion.id)} {...card(suggestion.id)} />
  );
  useEffect(() => {
    const review = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typingInAField(event.target)) return;
      if (event.key === "Escape" && open) {
        onOpen(null);
        event.preventDefault();
        return;
      }
      if (!shown.length) return;
      const opened = changes.find(({ id }) => id === open);
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") stepTo(steppedTo(shown, open, key === "j" ? 1 : -1));
      else if (key === "a" && opened) mirador().apply({ op: opened.approved ? "unapprove" : "approve", change: opened.id });
      else if (key === "d" && opened) onDrop(opened.id);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", review);
    return () => window.removeEventListener("keydown", review);
  });
  const tabList = (
    <div className="tabs" role="tablist">
      {tabs.map(({ id, title, count }) => (
        <button key={id} role="tab" aria-selected={tab === id} aria-expanded={compact ? !folded : undefined} onClick={() => choose(id)}>
          {title} <span className="count">{count}</span>
          {id === "changes" && tab !== "changes" && newFromTheAgent > 0 && <span className="new">{newFromTheAgent} new</span>}
        </button>
      ))}
    </div>
  );
  const sendButton = (
    <button className="primary" disabled={approved === 0} onClick={() => mirador().run("push")}>
      Send{compact ? "" : " to Google Docs"}
      {approved ? ` (${approved})` : ""}
    </button>
  );
  if (folded)
    return (
      <aside className="sidebar folded">
        {tabList}
        {changes.length > 0 && sendButton}
      </aside>
    );
  return (
    <aside className="sidebar">
      {compact && <button className="handle" aria-label="Fold the list" onClick={() => setFolded(true)} />}
      {tabList}
      <div className="panel" role="tabpanel" aria-label={tabs.find(({ id }) => id === tab)!.title}>
        {tab === "changes" &&
          (changes.length === 0 ? (
            <p className="quiet">Nothing to send yet. Select text in the doc to ask for a change, or ask the agent in the chat.</p>
          ) : (
            <>
              <AuthorFilterRow changes={changes} author={author} onAuthor={setAuthor} />
              <ul>
                {shown.map((change) => (
                  <ChangeCard key={change.id} change={change} snapshot={snapshot} direct={goesInDirectly(document, change)} onDrop={onDrop} {...card(change.id)} />
                ))}
              </ul>
            </>
          ))}
        {tab === "comments" && (
          <>
            {openThreads.length === 0 ? <p className="quiet">No open comments. Select text to write one.</p> : <ul>{openThreads.map(threadCard)}</ul>}
            {resolvedThreads.length > 0 && (
              <button className="link" onClick={() => setShowResolved(!showResolved)}>
                {showResolved ? "Hide resolved" : `Show resolved (${resolvedThreads.length})`}
              </button>
            )}
            {showResolved && <ul>{resolvedThreads.map(threadCard)}</ul>}
          </>
        )}
        {tab === "suggestions" && (
          <>
            {activeSuggestions.length === 0 ? <p className="quiet">No suggestions waiting in the doc.</p> : <ul>{activeSuggestions.map(suggestionCard)}</ul>}
            {decidedSuggestions.length > 0 && (
              <button className="link" onClick={() => setShowDecided(!showDecided)}>
                {showDecided ? "Hide decided" : `Show decided (${decidedSuggestions.length})`}
              </button>
            )}
            {showDecided && <ul>{decidedSuggestions.map(suggestionCard)}</ul>}
          </>
        )}
      </div>
      {changes.length > 0 && (
        <div className="send-bar">
          {shown.length > 0 && <Stepper changes={shown} open={open} onOpen={stepTo} />}
          {!touchScreen && <p className="quiet keys">J and K step through the changes, A approves, D drops</p>}
          <div className="row">
            {waitingShown.length > 0 && <button onClick={approveShown}>{author === "all" ? "Approve all" : `Approve all ${author === "agent" ? "the agent's" : "yours"}`}</button>}
            {sendButton}
          </div>
        </div>
      )}
    </aside>
  );
}

/** What leaving the paragraph the user types in would send, or why it can't be sent. */
interface Draft {
  block: string;
  text: string;
  problem: boolean;
}

function draftOf(document: GoogleDoc, block: string, typed: string): Draft | null {
  try {
    const { body, replaces } = writtenChange(document.snapshot!, document.changes, block, typed);
    if (body) return { block, text: `Will send: ${changeSummary(body)}`, problem: false };
    return replaces.length ? { block, text: "Will take back your edits here.", problem: false } : null;
  } catch (error) {
    return { block, text: (error as Error).message, problem: true };
  }
}

/** Under the paragraph being typed in, so the user sees what they will send before they leave it. */
function DraftLine({ draft, docArea }: { draft: Draft; docArea: RefObject<HTMLDivElement | null> }) {
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const update = () => {
      const rect = docArea.current?.querySelector(`[data-block="${CSS.escape(draft.block)}"]`)?.getBoundingClientRect();
      const next = rect ? { top: rect.bottom + window.scrollY + 2, left: rect.left + window.scrollX } : null;
      setPlace((now) => (now?.top === next?.top && now?.left === next?.left ? now : next));
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [draft.block, draft.text, docArea]);
  if (!place) return null;
  return (
    <div className={draft.problem ? "draft refused" : "draft"} style={touchScreen ? undefined : place} role="status">
      {draft.text}
    </div>
  );
}

/** A compact menu button that closes on outside click or Escape. */
function MenuButton({ label, trigger, buttonClassName, children }: { label: string; trigger: React.ReactNode; buttonClassName?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", closeOutside);
    window.addEventListener("keydown", closeEsc);
    return () => {
      window.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("keydown", closeEsc);
    };
  }, [open]);
  return (
    <div className="more" ref={menu}>
      <button className={buttonClassName} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <div className="menu" role="menu" onClick={(event) => (event.target as Element).closest("button") && setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

function OutlineMenu({ headings, onJump }: { headings: DocHeading[]; onJump(blockId: string): void }) {
  return (
    <MenuButton label="Outline" trigger="Outline ▾">
      <div className="outline-list">
        {headings.map((heading) => (
          <button
            key={heading.blockId}
            className={`outline-item level-${heading.level}`}
            onClick={() => onJump(heading.blockId)}
          >
            {heading.text}
          </button>
        ))}
      </div>
    </MenuButton>
  );
}

/** Shift and the arrows select while typing too, and that isn't a question for the agent. */
const typingInAParagraph = () => (window.document.activeElement as HTMLElement | null)?.isContentEditable === true;

/** Approve and Drop beside the text of the change that is open, repositioned across scroll and resize. */
function ChangeActions({
  change,
  docArea,
  onDrop,
}: {
  change: Change;
  docArea: RefObject<HTMLDivElement | null>;
  onDrop(id: string): void;
}) {
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const marked = docArea.current?.querySelector(`[data-mark="${CSS.escape(change.id)}"]`);
      const rect = marked?.getBoundingClientRect();
      const next = rect ? popoverCoords(rect, docArea, 260, 42, 6) : null;
      setPlace((now) => (now?.top === next?.top && now?.left === next?.left ? now : next));
    };
    measure();
    let frames = 18;
    let raf = 0;
    const settle = () => {
      measure();
      if (--frames > 0) raf = requestAnimationFrame(settle);
    };
    raf = requestAnimationFrame(settle);
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [change.id, change.approved, docArea]);
  if (!place) return null;
  return (
    <div className="change-actions" style={place} role="dialog" aria-label={`Change ${change.id}`} onPointerDown={(event) => event.stopPropagation()}>
      <span className="quiet">
        {change.id} · {change.by === "you" ? "You" : "Agent"}
      </span>
      <ApprovalButtons change={change} onDrop={onDrop} />
    </div>
  );
}

/** Copies text inside a sandboxed iframe, trying Clipboard API first and falling back to execCommand. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = window.document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    window.document.body.append(area);
    area.select();
    const ok = window.document.execCommand("copy");
    area.remove();
    return ok;
  }
}

interface Notice {
  text: string;
  suggestionId?: string;
}

export function App({ state }: { state: AppDocumentState<GoogleDoc> }) {
  const document = state.document;
  const [focused, setFocused] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ selected: Selected; mode: SelectionMode } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dismissedRunId, setDismissedRunId] = useState<number | null>(null);
  const [preview, setPreview] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [focusedBlock, setFocusedBlock] = useState<string | null>(null);
  const selectingStyle = useRef(false);
  const docArea = useRef<HTMLDivElement>(null);
  const pendingPullUrl = useRef<string | null>(null);
  const openChange = document.changes.find(({ id }) => id === open);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [typingOn, setTypingOn] = useState(!touchScreen);
  const compact = useNarrow();
  useKeyboardHeight();

  const busy = state.task?.state === "running";
  const latest = useRef(document);
  latest.current = document;

  useEffect(() => {
    if (pendingPullUrl.current && !busy && document.url === pendingPullUrl.current && document.documentId && !document.snapshot) {
      pendingPullUrl.current = null;
      mirador().run("pull");
    }
  }, [document.url, document.documentId, document.snapshot, busy]);

  const headings = useMemo(() => (document.snapshot ? headingsOf(document.snapshot) : []), [document.snapshot]);

  const handleFocusBlock = (block: string | null) => {
    if (block !== null) setFocusedBlock(block);
    else if (!selectingStyle.current) setFocusedBlock(null);
  };
  const switchTyping = () => {
    if (typingOn) (window.document.activeElement as HTMLElement | null)?.blur();
    setTypingOn(!typingOn);
  };
  const typing = (block: string, text: string | null) => setDraft(text === null ? null : draftOf(latest.current, block, text));
  const write = (block: string, text: string) => {
    const current = latest.current;
    try {
      writtenChange(current.snapshot!, current.changes, block, text);
    } catch (error) {
      setNotice({ text: (error as Error).message });
      return false;
    }
    setNotice(null);
    mirador().apply({ op: "write", block, text });
    return true;
  };
  const readAt = document.snapshot && formatReadAt(document.snapshot.pulledAt);
  const openShowingText = (id: string | null) => {
    setOpen(id);
    setFocused(null);
    if (id) docArea.current?.querySelector(`[data-mark="${CSS.escape(id)}"], [data-suggestions~="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const dropChange = (id: string) => {
    const next = open === id ? nextAfterDrop(latest.current.changes, id) : open;
    mirador().apply({ op: "drop", change: id });
    if (open === id) openShowingText(next);
  };
  const jumpToBlock = (blockId: string) => {
    docArea.current?.querySelector(`[data-block="${CSS.escape(blockId)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const jumpToTab = (tabId: string) => {
    setActiveTabId(tabId);
    docArea.current?.querySelector(`[data-tab="${CSS.escape(tabId)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const linkAndPull = (url: string) => {
    if (document.url === url && document.documentId) {
      mirador().run("pull");
      return;
    }
    pendingPullUrl.current = url;
    mirador().apply({ op: "link", url });
  };
  const handleFormatShortcut = (kind: FormatShortcut) => {
    const snapshot = latest.current.snapshot;
    if (!snapshot) return;
    const found = selectionIn(snapshot, window.getSelection());
    if (!found) return;
    if (kind === "link") {
      setSelected({ selected: found, mode: "link" });
      return;
    }
    applyFromBox(
      latest.current,
      found.parts,
      { toggle: kind },
      (message) => setNotice(message ? { text: message } : null),
      () => {
        setSelected(null);
        window.getSelection()?.removeAllRanges();
      },
    );
  };
  const restyleFocusedParagraph = (label: string) => {
    if (!focusedBlock || !document.snapshot) return;
    const choice = PARAGRAPH_CHOICES.find((item) => item.label === label);
    if (!choice) return;
    const found = findParagraph(document.snapshot, focusedBlock);
    if (!found) return;
    const part: SelectedPart = { block: focusedBlock, quote: found.paragraph.text, at: 0 };
    applyFromBox(
      document,
      [part],
      { paragraph: choice.op },
      (message) => setNotice(message ? { text: message } : null),
      () => setFocusedBlock(null),
    );
  };
  const askAboutTable = (tableId: string, rows: string[][]) => {
    const previewRows = rows
      .slice(0, 5)
      .map((row) => row.join(" | "))
      .join("\n");
    void mirador().prompt(`About table ${tableId} (tables are read-only in this view):\n${previewRows}\n\nPlease review or suggest updates for this table.`);
  };
  const handleCopyLink = async () => {
    if (!document.url) return;
    if (await copyText(document.url)) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    }
  };

  useEffect(() => {
    const noted = document.snapshot;
    if (!noted) return;
    const offerToAsk = () => {
      const found = selectionIn(noted, window.getSelection());
      if (found) setSelected({ selected: found, mode: "compact" });
    };
    let pressing = false;
    const onPointerDown = (event: PointerEvent) => {
      pressing = true;
      setSelected(null);
      const target = event.target as Element | null;
      if (!target?.closest(".focused-style") && !target?.closest(".writable")) {
        selectingStyle.current = false;
        setFocusedBlock(null);
      }
      if (docArea.current?.contains(target) && !target?.closest("[data-mark], [data-suggestions], .change-actions")) {
        setOpen(null);
      }
    };
    const pressEnded = (event: PointerEvent) => {
      pressing = false;
      if (docArea.current?.contains(event.target as Node)) setTimeout(offerToAsk, 0);
    };
    // A touch screen selects by a long press, which cancels the touch, and by handles the page never hears of.
    const onSelectionChange = () => {
      if (!pressing && !typingInAParagraph()) offerToAsk();
    };
    const onTyping = (event: Event) => {
      if (docArea.current?.contains(event.target as Node)) setSelected(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", pressEnded);
    window.addEventListener("pointercancel", pressEnded);
    window.document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("input", onTyping);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", pressEnded);
      window.removeEventListener("pointercancel", pressEnded);
      window.document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("input", onTyping);
    };
  }, [document.snapshot]);

  const hasDiffs = Boolean(document.snapshot && (document.changes.length > 0 || document.snapshot.suggestions.length > 0));
  const focusedStyleLabel = focusedBlock && document.snapshot ? currentParagraphLabel(document.snapshot, document.changes, [focusedBlock]) : "";

  return (
    <div className="app">
      <div className="top-bar">
        <header>
          <div className="title">
            <h2>{document.snapshot?.title ?? "Google Docs"}</h2>
            {document.snapshot && (
              <div className="title-meta">
                <span className="quiet">{readAt}</span>
                {document.directEdits && (
                  <span className="badge direct" title="Your own edits go straight into the doc on Send">
                    Direct edits
                  </span>
                )}
              </div>
            )}
          </div>
          {document.snapshot && (
            <div className="header-actions row">
              {!compact && !touchScreen && focusedBlock && (
                <select
                  className="focused-style"
                  aria-label="Focused paragraph style"
                  value={focusedStyleLabel}
                  onPointerDown={() => {
                    selectingStyle.current = true;
                  }}
                  onBlur={() => {
                    selectingStyle.current = false;
                    setFocusedBlock(null);
                  }}
                  onChange={(event) => {
                    selectingStyle.current = false;
                    restyleFocusedParagraph(event.target.value);
                  }}
                >
                  <option value="" disabled>
                    Paragraph…
                  </option>
                  {PARAGRAPH_CHOICES.map(({ label }) => (
                    <option key={label} value={label}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
              {!compact && !touchScreen && headings.length >= 2 && <OutlineMenu headings={headings} onJump={jumpToBlock} />}
              {!compact && hasDiffs && (
                <button className={preview ? "toggle-active" : undefined} aria-pressed={preview} onClick={() => setPreview(!preview)}>
                  {preview ? "Preview" : "Diffs on"}
                </button>
              )}
              {!compact && !touchScreen && <ReadButton disabled={busy} again />}
              <MenuButton label="More" trigger="⋮" buttonClassName="more-icon">
                <p className="quiet">Read as {document.snapshot.account}</p>
                <ReadButton disabled={busy} again />
                {document.url && <button onClick={() => void handleCopyLink()}>{copiedLink ? "Copied doc link" : "Copy doc link"}</button>}
                {compact && hasDiffs && <button onClick={() => setPreview(!preview)}>{preview ? "Show diffs" : "Clean preview"}</button>}
                <SignInButton disabled={busy} />
                <label className="switch">
                  <input type="checkbox" checked={document.directEdits} onChange={(event) => mirador().apply({ op: "direct-edits", on: event.target.checked })} />
                  My edits go in directly, not as suggestions
                </label>
              </MenuButton>
            </div>
          )}
        </header>
        <TaskLine state={state} dismissedRunId={dismissedRunId} onDismiss={setDismissedRunId} />
        {notice && (
          <p className="problem task-row">
            <span>{notice.text}</span>{" "}
            <span className="row">
              {notice.suggestionId && (
                <button
                  onClick={() => {
                    const id = notice.suggestionId!;
                    setNotice(null);
                    openShowingText(id);
                  }}
                >
                  View suggestion
                </button>
              )}
              <button onClick={() => setNotice(null)}>OK</button>
            </span>
          </p>
        )}
      </div>
      {touchScreen && document.snapshot && (
        <button className="pencil" aria-label={typingOn ? "Done" : "Edit"} aria-pressed={typingOn} onClick={switchTyping}>
          {typingOn ? "✓" : "✎"}
        </button>
      )}
      {!document.url ? (
        <LinkForm busy={busy} onLink={linkAndPull} />
      ) : !document.snapshot ? (
        <Unread url={document.url} busy={busy} />
      ) : (
        <div className="body">
          <div className="doc" ref={docArea}>
            {document.snapshot.tabs.length > 1 && (
              <nav className="doc-tabs" aria-label="Document tabs">
                {document.snapshot.tabs.map((tab, index) => (
                  <button
                    key={tab.id}
                    aria-current={(activeTabId ?? document.snapshot!.tabs[0]?.id) === tab.id ? "true" : undefined}
                    onClick={() => jumpToTab(tab.id)}
                  >
                    {tab.title || `Tab ${index + 1}`}
                  </button>
                ))}
              </nav>
            )}
            <Doc
              snapshot={document.snapshot}
              changes={document.changes}
              editable={typingOn}
              preview={preview}
              focused={focused ?? open}
              onFocus={setFocused}
              onOpen={setOpen}
              onWrite={write}
              onTyping={typing}
              onFocusBlock={handleFocusBlock}
              onFormatShortcut={handleFormatShortcut}
              onLocked={(problem, suggestionId) => setNotice({ text: problem, suggestionId })}
              onAskTable={askAboutTable}
            />
          </div>
          <Sidebar
            document={{ ...document, snapshot: document.snapshot }}
            focused={focused}
            open={open}
            onFocus={setFocused}
            onOpen={openShowingText}
            onDrop={dropChange}
            compact={compact}
          />
        </div>
      )}
      {draft && <DraftLine draft={draft} docArea={docArea} />}
      {openChange && !selected && !draft && <ChangeActions change={openChange} docArea={docArea} onDrop={dropChange} />}
      {selected && (
        <SelectionBox
          selected={selected.selected}
          initialMode={selected.mode}
          document={document}
          docArea={docArea}
          onNotice={(message) => setNotice(message ? { text: message } : null)}
          onDone={() => {
            setSelected(null);
            window.getSelection()?.removeAllRanges();
          }}
        />
      )}
    </div>
  );
}
