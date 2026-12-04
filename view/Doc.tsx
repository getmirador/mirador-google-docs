import { memo, useEffect, useMemo, useRef, useState, type FocusEvent, type MouseEvent } from "react";
import { OBJECT_MARK, type Block, type Change, type List, type Paragraph, type ParagraphStyle, type Snapshot, type Tab, type TextLook } from "../shared/document.ts";
import { listOf } from "../shared/operations.ts";
import { editedText, unwritable } from "../shared/write.ts";
import { lookCss, runLook } from "./look.ts";
import { marksOf, piecesOf, restylesOf, styledRun, type Mark, type Piece, type Restyle } from "./marks.ts";

const TAGS: Record<string, "h1" | "h2" | "h3" | "h4" | "h5" | "h6"> = { TITLE: "h1", HEADING_1: "h1", HEADING_2: "h2", HEADING_3: "h3", HEADING_4: "h4", HEADING_5: "h5", HEADING_6: "h6" };

export type FormatShortcut = "bold" | "italic" | "underline" | "link";

interface Props {
  snapshot: Snapshot;
  changes: Change[];
  /** Whether the user can type in the doc now; a touch screen turns it on with Edit. */
  editable: boolean;
  /** Clean preview mode: hides deleted diff text and shows proposed additions as prose. */
  preview: boolean;
  focused: string | null;
  onFocus(id: string | null): void;
  /** Clicking marked text opens what marks it in the sidebar. */
  onOpen(id: string): void;
  /** The user left a paragraph they typed in: its text as they wrote it. Whether it was written. */
  onWrite(block: string, text: string): boolean;
  /** The text of the paragraph the user is typing in, as it is now, or null once they leave it. */
  onTyping(block: string, text: string | null): void;
  /** The user focused or blurred an editable paragraph. */
  onFocusBlock?(block: string | null): void;
  /** The user pressed ⌘B, ⌘I, ⌘U or ⌘K with text selected. */
  onFormatShortcut?(kind: FormatShortcut): void;
  /** The user clicked a paragraph that can't be typed in because of open suggestions. */
  onLocked?(problem: string, suggestionId?: string): void;
  /** The user clicked Ask agent on a read-only table. */
  onAskTable?(tableId: string, rows: string[][]): void;
}

type Shared = Pick<Props, "focused" | "onFocus" | "onOpen">;

/** Leaves contentEditable before opening a mark so review keys (J/K/A/D) work and narrow sheets unfold. */
function openMark(event: MouseEvent<HTMLElement>, id: string, onOpen: (id: string) => void) {
  if (!window.getSelection()?.isCollapsed) return;
  event.stopPropagation();
  const editableParent = event.currentTarget.closest<HTMLElement>("[contenteditable='true']");
  if (editableParent && window.document.activeElement === editableParent) editableParent.blur();
  onOpen(id);
}

function TextPiece({
  piece,
  base,
  focused,
  onFocus,
  onOpen,
  inPair = false,
}: {
  piece: Extract<Piece, { kind: "text" }>;
  base: TextLook | undefined;
  inPair?: boolean;
} & Shared) {
  const { mark } = piece;
  if (mark?.mine && mark.kind === "deleted") return null;
  const run = styledRun(piece.run, mark?.style);
  const suggestions = run.inserted ?? run.deleted ?? run.restyled;
  const opened = mark?.id ?? suggestions?.[0];
  const chip = run.chip;
  const look = runLook(run, base);
  const isFocused = !inPair && (mark?.id === focused || (focused !== null && suggestions?.includes(focused)));
  const classes = [
    look.bold && "bold",
    look.italic && "italic",
    look.underline && "underline",
    look.strikethrough && "strike",
    run.link && "link",
    chip && "chip",
    chip && `chip-${chip.kind}`,
    run.inserted && "their-insertion",
    run.deleted && "their-deletion",
    run.restyled && "their-restyle",
    run.object && "object",
    mark && `mark-${mark.kind}`,
    mark?.approved && !mark.mine && "approved",
    mark?.kind === "formatted" && mark.mine && "mine",
    isFocused && "focused",
  ]
    .filter(Boolean)
    .join(" ");
  const text = chip ? chip.label : run.object ? "▣".repeat(piece.text.length) : piece.text;
  return (
    <span
      className={classes || undefined}
      style={lookCss(look)}
      data-start={piece.start}
      data-mark={inPair ? undefined : mark?.id}
      data-suggestions={suggestions?.join(" ")}
      data-object={run.object ? "" : undefined}
      data-places={run.object ? piece.text.length : undefined}
      contentEditable={run.object ? false : undefined}
      title={run.link ?? chip?.url}
      onClick={opened ? (event) => openMark(event, opened, onOpen) : undefined}
      onMouseEnter={!inPair && mark ? () => onFocus(mark.id) : undefined}
      onMouseLeave={!inPair && mark ? () => onFocus(null) : undefined}
    >
      {text}
    </span>
  );
}

/** A change's added text: the agent's can't be typed in, the user's own reads as already written. */
function AddedPiece({
  mark,
  text,
  focused,
  onFocus,
  onOpen,
  inPair = false,
}: {
  mark: Mark;
  text: string;
  inPair?: boolean;
} & Shared) {
  const className = ["added", mark.mine && "mine", mark.approved && !mark.mine && "approved", !inPair && mark.id === focused && "focused"].filter(Boolean).join(" ");
  if (mark.mine)
    return (
      <span className={className} data-mark={mark.id} onClick={(event) => openMark(event, mark.id, onOpen)}>
        {text}
      </span>
    );
  return (
    <ins
      className={className}
      data-mark={inPair ? undefined : mark.id}
      contentEditable={false}
      onClick={(event) => openMark(event, mark.id, onOpen)}
      onMouseEnter={!inPair ? () => onFocus(mark.id) : undefined}
      onMouseLeave={!inPair ? () => onFocus(null) : undefined}
    >
      {text}
    </ins>
  );
}

type RenderNode =
  | { kind: "pair"; deleted: Extract<Piece, { kind: "text" }>; added: Extract<Piece, { kind: "added" }>; mark: Mark }
  | { kind: "piece"; piece: Piece };

/** Groups an agent's replace (deleted span immediately followed by its added span) so focus outlines them as one unit. */
function groupedPieces(pieces: Piece[]): RenderNode[] {
  const nodes: RenderNode[] = [];
  for (let index = 0; index < pieces.length; index++) {
    const current = pieces[index]!;
    const next = pieces[index + 1];
    if (
      current.kind === "text" &&
      current.mark?.kind === "deleted" &&
      !current.mark.mine &&
      next?.kind === "added" &&
      !next.mark.mine &&
      next.mark.id === current.mark.id
    ) {
      nodes.push({ kind: "pair", deleted: current, added: next, mark: current.mark });
      index++;
    } else {
      nodes.push({ kind: "piece", piece: current });
    }
  }
  return nodes;
}

/** After a line break at the end of a paragraph, the caret has nowhere to go but before it; this gives it a place after it. */
const CARET_HOLDER = "\u200B";

/** The text a paragraph shows as typed: images and chips as their mark, and none of the agent's added text. */
function typedText(paragraph: HTMLElement): string {
  const textOf = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof HTMLElement)) return "";
    if (node.dataset.object !== undefined) return OBJECT_MARK.repeat(Number(node.dataset.places ?? 0));
    if (node !== paragraph && !node.isContentEditable) return "";
    return [...node.childNodes].map(textOf).join("");
  };
  return textOf(paragraph).replaceAll(CARET_HOLDER, "");
}

const STEPS: Record<string, { by: 1 | -1; vertical: boolean }> = {
  ArrowDown: { by: 1, vertical: true },
  ArrowUp: { by: -1, vertical: true },
  ArrowRight: { by: 1, vertical: false },
  ArrowLeft: { by: -1, vertical: false },
};

const caretPlace = () => {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  return range && { node: selection!.focusNode, offset: selection!.focusOffset, rect: range.getBoundingClientRect() };
};

/** Puts the caret in a paragraph: at its start or end, or, coming from above or below, as near across as it was. */
function placeCaretIn(paragraph: HTMLElement, by: 1 | -1, across: number | null) {
  paragraph.focus();
  paragraph.scrollIntoView({ block: "nearest" });
  const box = paragraph.getBoundingClientRect();
  const atPoint = across === null ? null : paragraph.ownerDocument.caretRangeFromPoint?.(across, by > 0 ? box.top + 4 : box.bottom - 4);
  const range = atPoint && paragraph.contains(atPoint.startContainer) ? atPoint : paragraph.ownerDocument.createRange();
  if (range !== atPoint) {
    range.selectNodeContents(paragraph);
    range.collapse(by > 0);
  }
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
}

/**
 * Arrow keys go on into the next paragraph the user can type in, as in Docs: each paragraph is its own place to type,
 * so the browser's own caret stops at its edges. When a key leaves the caret where it was, or on its line for up and
 * down, the caret moves on.
 */
function stepAcrossParagraphs(event: KeyboardEvent) {
  const step = STEPS[event.key];
  if (!step || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
  const paragraph = (event.target as Element).closest<HTMLElement>(".writable");
  const before = caretPlace();
  if (!paragraph || !before) return;
  requestAnimationFrame(() => {
    const after = caretPlace();
    const moved = step.vertical ? after && Math.abs(after.rect.top - before.rect.top) > 2 : after && (after.node !== before.node || after.offset !== before.offset);
    if (moved || paragraph.ownerDocument.activeElement !== paragraph) return;
    const writable = [...paragraph.closest("article")!.querySelectorAll<HTMLElement>(".writable")];
    const next = writable[writable.indexOf(paragraph) + step.by];
    if (next) placeCaretIn(next, step.by, step.vertical ? before.rect.left : null);
  });
}

/** Formatting such as ⌘B would only look made in the page: we prevent browser DOM edits and turn shortcuts into changes instead. */
function refuseFormatting(event: InputEvent) {
  if (event.inputType.startsWith("format")) event.preventDefault();
}

/** Enter as the input it asks for rather than as a key: a phone's keyboard may send no key for it. */
function breakLineOnEnter(event: InputEvent) {
  if (event.inputType !== "insertParagraph" && event.inputType !== "insertLineBreak") return;
  if (!(event.target as Element).closest(".writable")) return;
  event.preventDefault();
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range) return;
  range.deleteContents();
  const lineBreak = document.createTextNode(`\n${CARET_HOLDER}`);
  range.insertNode(lineBreak);
  selection!.collapse(lineBreak, lineBreak.length);
}

const firstSuggestionIn = (paragraph: Paragraph): string | undefined =>
  paragraph.restyled?.[0] ?? paragraph.runs.find((run) => run.inserted?.[0] || run.deleted?.[0] || run.restyled?.[0])?.inserted?.[0] ?? paragraph.runs.find((run) => run.deleted?.[0])?.deleted?.[0] ?? paragraph.runs.find((run) => run.restyled?.[0])?.restyled?.[0];

interface ParagraphProps extends Shared {
  paragraph: Paragraph;
  /** The doc's named styles, whose look is the base under its runs' own. */
  styles?: Partial<Record<ParagraphStyle, TextLook>>;
  marks: Mark[];
  /** The paragraph's text with the user's own edits made, as they type on from. */
  written: string;
  /** A pending change of its style or list, shown as made. */
  restyle?: Restyle;
  /** Its number in a numbered list, as the doc shows it with the pending changes made. */
  number?: number;
  editing: boolean;
  /** The user left it with a write the doc hasn't shown yet, so it keeps what they typed until it does. */
  settling: boolean;
  editable: boolean;
  onEditing(block: string): void;
  onLeave(block: string, wrote: boolean): void;
  onWrite: Props["onWrite"];
  onTyping: Props["onTyping"];
  onLocked: Props["onLocked"];
}

/** While the user types in a paragraph, and until the doc shows what they wrote, React leaves it alone: the text they typed is in the page, not in its pieces. */
const ParagraphView = memo(
  function ParagraphView({ paragraph, styles, marks, written, restyle, number, editable, focused, onFocus, onOpen, onEditing, onLeave, onWrite, onTyping, onLocked }: ParagraphProps) {
    const style = restyle?.style ?? paragraph.style;
    const base = styles?.[style as ParagraphStyle];
    const list = restyle?.list ?? listOf(paragraph);
    const Tag = TAGS[style] ?? "p";
    const nodes = groupedPieces(piecesOf(paragraph, marks));
    const problem = editable ? unwritable(paragraph) : null;
    const writable = editable && !problem;
    const opened = restyle?.id ?? paragraph.restyled?.[0];
    const className =
      [
        style === "SUBTITLE" && "subtitle",
        list !== "none" && "bullet",
        list === "numbered" && "numbered",
        restyle && "restyled",
        restyle?.mine && "mine",
        restyle?.approved && !restyle.mine && "approved",
        paragraph.restyled && "their-paragraph-restyle",
        focused !== null && (restyle?.id === focused || paragraph.restyled?.includes(focused)) && "focused",
        writable && "writable",
        problem && "locked",
      ]
        .filter(Boolean)
        .join(" ") || undefined;
    const leave = (event: FocusEvent<HTMLElement>) => {
      onTyping(paragraph.id, null);
      const text = typedText(event.currentTarget);
      onLeave(paragraph.id, text !== written && onWrite(paragraph.id, text));
    };
    const handleClick = (event: MouseEvent<HTMLElement>) => {
      if (opened && event.target === event.currentTarget) {
        openMark(event, opened, onOpen);
        return;
      }
      if (problem && onLocked && window.getSelection()?.isCollapsed) {
        onLocked(problem, firstSuggestionIn(paragraph));
      }
    };
    return (
      <Tag
        className={className}
        data-block={paragraph.id}
        data-mark={restyle?.id}
        data-suggestions={paragraph.restyled?.join(" ")}
        data-number={number}
        style={{ ...lookCss(base), ...(list !== "none" && { marginInlineStart: `${1.5 + (paragraph.bullet?.nesting ?? 0) * 1.5}em` }) }}
        contentEditable={writable}
        suppressContentEditableWarning
        spellCheck={writable}
        title={problem ?? undefined}
        onClick={opened || problem ? handleClick : undefined}
        onFocus={writable ? () => onEditing(paragraph.id) : undefined}
        onBlur={writable ? leave : undefined}
        onInput={writable ? (event) => onTyping(paragraph.id, typedText(event.currentTarget)) : undefined}
      >
        {nodes.map((node, index) => {
          if (node.kind === "pair") {
            const pairClasses = ["diff-pair", node.mark.approved && "approved", node.mark.id === focused && "focused"].filter(Boolean).join(" ");
            return (
              <span
                key={index}
                className={pairClasses}
                data-mark={node.mark.id}
                onMouseEnter={() => onFocus(node.mark.id)}
                onMouseLeave={() => onFocus(null)}
              >
                <TextPiece piece={node.deleted} base={base} focused={focused} onFocus={onFocus} onOpen={onOpen} inPair />
                <AddedPiece mark={node.added.mark} text={node.added.text} focused={focused} onFocus={onFocus} onOpen={onOpen} inPair />
              </span>
            );
          }
          return node.piece.kind === "text" ? (
            <TextPiece key={index} piece={node.piece} base={base} focused={focused} onFocus={onFocus} onOpen={onOpen} />
          ) : (
            <AddedPiece key={index} mark={node.piece.mark} text={node.piece.text} focused={focused} onFocus={onFocus} onOpen={onOpen} />
          );
        })}
        {paragraph.text === "" && nodes.length === 0 && <br />}
      </Tag>
    );
  },
  (before, after) => (before.editing || before.settling) && (after.editing || after.settling),
);

function BlockView({
  block,
  onAskTable,
  ...rest
}: {
  block: Block;
  marks: Map<string, Mark[]>;
  written: (paragraph: Paragraph) => string;
  restyles: Map<string, Restyle>;
  numbers: Map<string, number>;
  editing: string | null;
  settling: string[];
  editable: boolean;
  styles?: Partial<Record<ParagraphStyle, TextLook>>;
  onEditing(block: string): void;
  onLeave: ParagraphProps["onLeave"];
  onWrite: Props["onWrite"];
  onTyping: Props["onTyping"];
  onLocked: Props["onLocked"];
  onAskTable: Props["onAskTable"];
} & Shared) {
  if (block.kind === "table")
    return (
      <div className="table-wrap">
        <div className="table-bar">
          <span className="quiet">Table (read-only)</span>
          {onAskTable && (
            <button type="button" className="table-ask" onClick={() => onAskTable(block.id, block.rows)}>
              Ask agent about table
            </button>
          )}
        </div>
        <table data-block={block.id}>
          <tbody>
            {block.rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, column) => (
                  <td key={column}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  const { marks, written, restyles, numbers, editing, settling, styles, ...shared } = rest;
  return <ParagraphView paragraph={block} styles={styles} marks={marks.get(block.id) ?? []} written={written(block)} restyle={restyles.get(block.id)} number={numbers.get(block.id)} editing={editing === block.id} settling={settling.includes(block.id)} {...shared} />;
}

/** What one of the user's own marks changes in the text, as the paragraph shows it. */
const editOfMark = ({ kind, start, end, added }: Mark) => (kind === "point" ? { start: added!.at, end: added!.at, text: added!.text } : { start, end, text: added?.text ?? "" });

/** The numbers of a tab's numbered paragraphs, counted at each nesting level from where the list starts. */
function numbersOf(tab: Tab, listAfterChanges: (paragraph: Paragraph) => List, numbers: Map<string, number>) {
  let counts: number[] = [];
  for (const block of tab.blocks) {
    const list = block.kind === "paragraph" ? listAfterChanges(block) : "none";
    if (block.kind !== "paragraph" || list === "none") {
      counts = [];
      continue;
    }
    const nesting = block.bullet?.nesting ?? 0;
    counts = counts.slice(0, nesting + 1);
    counts[nesting] = list === "numbered" ? (counts[nesting] ?? 0) + 1 : 0;
    if (list === "numbered") numbers.set(block.id, counts[nesting]!);
  }
  return numbers;
}

const FORMAT_KEYS: Record<string, FormatShortcut> = { b: "bold", i: "italic", u: "underline", k: "link" };

/** The doc as Google shows it, with the pending changes and the open threads marked in its text; the user types into its paragraphs. */
export function Doc({ snapshot, changes, editable, preview, focused, onFocus, onOpen, onWrite, onTyping, onFocusBlock, onFormatShortcut, onLocked, onAskTable }: Props) {
  const marks = useMemo(() => marksOf(snapshot, changes), [snapshot, changes]);
  const restyles = useMemo(() => restylesOf(snapshot, changes), [snapshot, changes]);
  const numbers = useMemo(() => {
    const listAfterChanges = (paragraph: Paragraph) => restyles.get(paragraph.id)?.list ?? listOf(paragraph);
    return snapshot.tabs.reduce((numbers, tab) => numbersOf(tab, listAfterChanges, numbers), new Map<string, number>());
  }, [snapshot, restyles]);
  const page = useRef<HTMLElement>(null);
  const shortcutRef = useRef(onFormatShortcut);
  shortcutRef.current = onFormatShortcut;
  useEffect(() => {
    const article = page.current!;
    const handleShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const shortcut = FORMAT_KEYS[event.key.toLowerCase()];
      if (!shortcut) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      event.preventDefault();
      shortcutRef.current?.(shortcut);
    };
    article.addEventListener("beforeinput", breakLineOnEnter);
    article.addEventListener("beforeinput", refuseFormatting);
    article.addEventListener("keydown", stepAcrossParagraphs);
    article.addEventListener("keydown", handleShortcut);
    return () => {
      article.removeEventListener("keydown", handleShortcut);
      article.removeEventListener("keydown", stepAcrossParagraphs);
      article.removeEventListener("beforeinput", breakLineOnEnter);
      article.removeEventListener("beforeinput", refuseFormatting);
    };
  }, []);
  const [editing, setEditing] = useState<string | null>(null);
  /** Bumped when the user is done with a paragraph, so React draws it afresh rather than on top of what they typed. */
  const [drawn, setDrawn] = useState<Record<string, number>>({});
  const redraw = (blocks: string[]) => setDrawn((counts) => ({ ...counts, ...Object.fromEntries(blocks.map((block) => [block, (counts[block] ?? 0) + 1])) }));
  const [settling, setSettling] = useState<string[]>([]);
  useEffect(() => {
    const settled = settling.filter((block) => block !== editing);
    if (!settled.length) return;
    redraw(settled);
    setSettling((blocks) => blocks.filter((block) => !settled.includes(block)));
  }, [snapshot, changes]);
  const written = (paragraph: Paragraph) => editedText(paragraph.text, (marks.get(paragraph.id) ?? []).filter(({ mine, kind }) => mine && kind !== "formatted").map(editOfMark));
  const startEditing = (block: string) => {
    setEditing(block);
    onFocusBlock?.(block);
  };
  const leave = (block: string, wrote: boolean) => {
    setEditing(null);
    onFocusBlock?.(null);
    if (wrote) setSettling((blocks) => [...blocks, block]);
    else redraw([block]);
  };
  return (
    <article className={preview ? "page preview" : "page"} ref={page}>
      {snapshot.tabs.map((tab) => (
        <section key={tab.id} data-tab={tab.id}>
          {snapshot.tabs.length > 1 && <div className="tab-title">{tab.title}</div>}
          {tab.blocks.map((block) => (
            <BlockView
              key={`${block.id}:${drawn[block.id] ?? 0}`}
              block={block}
              styles={tab.styles}
              marks={marks}
              written={written}
              restyles={restyles}
              numbers={numbers}
              editing={editing}
              settling={settling}
              editable={editable}
              onEditing={startEditing}
              onLeave={leave}
              onWrite={onWrite}
              onTyping={onTyping}
              onLocked={onLocked}
              onAskTable={onAskTable}
              focused={focused}
              onFocus={onFocus}
              onOpen={onOpen}
            />
          ))}
        </section>
      ))}
    </article>
  );
}

/** The selected text of one paragraph: a selection over several paragraphs has a part for each. */
export interface SelectedPart {
  block: string;
  quote: string;
  at: number;
}

export interface Selected {
  parts: SelectedPart[];
  /** Where the selection shows, for the box asking what to do with it. */
  rect: DOMRect;
}

/** Where a point of a selection falls in its paragraph's text, from the piece it is in; null in a change's added text. */
function offsetOf(node: Node, offset: number): { block: string; at: number } | null {
  const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
  const block = element?.closest<HTMLElement>("[data-block]");
  if (!block || element?.closest("ins")) return null;
  const piece = element?.closest<HTMLElement>("[data-start]");
  if (!piece) return offset === 0 && element === block ? { block: block.dataset.block!, at: 0 } : null;
  const places = piece.dataset.places !== undefined ? Number(piece.dataset.places) : (piece.textContent?.length ?? 0);
  const inPiece = node.nodeType === Node.TEXT_NODE ? Math.min(offset, places) : 0;
  return { block: block.dataset.block!, at: Number(piece.dataset.start) + inPiece };
}

/** The text selected in the doc, as each paragraph's own text, or null for a selection that can't be asked about. */
export function selectionIn(snapshot: Snapshot, selection: Selection | null): Selected | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = offsetOf(range.startContainer, range.startOffset);
  const end = offsetOf(range.endContainer, range.endOffset);
  if (!start || !end) return null;
  const blocks = snapshot.tabs.flatMap((tab) => tab.blocks);
  const first = blocks.findIndex((block) => block.id === start.block);
  const last = blocks.findIndex((block) => block.id === end.block);
  if (first === -1 || last < first || (first === last && end.at <= start.at)) return null;
  const parts = blocks
    .slice(first, last + 1)
    .filter((block): block is Paragraph => block.kind === "paragraph")
    .map((paragraph) => {
      const from = paragraph.id === start.block ? start.at : 0;
      const to = paragraph.id === end.block ? end.at : paragraph.text.length;
      return { block: paragraph.id, quote: paragraph.text.slice(from, to), at: from };
    })
    .filter(({ quote }) => quote.trim());
  if (!parts.length || (parts.length === 1 && parts[0].quote.includes(OBJECT_MARK))) return null;
  return { parts, rect: range.getBoundingClientRect() };
}
