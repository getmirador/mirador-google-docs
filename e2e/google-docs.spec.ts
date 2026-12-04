import { readFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { fakeGcloud } from "../tests/fake-google.ts";

const miradorDir = process.env.MIRADOR_DIR ?? join(import.meta.dirname, "..", "..", "visualized-claude-sessions");
const pluginDir = process.env.GOOGLE_DOCS_PLUGIN_DIR ?? join(import.meta.dirname, "..");
const profileName = "docs";
const launchPlan = JSON.parse(readFileSync(join(import.meta.dirname, "..", "tests", "fixtures", "launch-plan.json"), "utf8"));
const resolvedThread = { commentId: "doco.old", status: "RESOLVED", plainTextQuote: "Q3", headPost: { postId: "doco.old", content: "Is Q3 firm?", author: { displayName: "Ben" } } };
const fixture = { ...launchPlan, comments: [...launchPlan.comments, resolvedThread] };
const notesTab = [...fixture.tabs, ...fixture.tabs.flatMap((tab: { childTabs?: unknown[] }) => tab.childTabs ?? [])].find((tab) => tab.tabProperties.tabId === "t.1");
notesTab.documentTab.body.content.push({ startIndex: 13, endIndex: 14, paragraph: { elements: [{ startIndex: 13, endIndex: 14, textRun: { content: "\n", textStyle: {} } }], paragraphStyle: { namedStyleType: "NORMAL_TEXT" } } });
const URL = "https://docs.google.com/document/d/1testDocumentIdForMiradorGoogleDocs/edit";

type Helpers = typeof import("../../visualized-claude-sessions/e2e/helpers.ts");
type TestHostModule = typeof import("../../visualized-claude-sessions/e2e/test-host.ts");
let mirador: Helpers;
let host: InstanceType<TestHostModule["TestHost"]>;
let gcloud: ReturnType<typeof fakeGcloud>;

/** The Docs API, as far as the plugin uses it: one doc, and every batchUpdate it is sent. */
const google = { batches: [] as { requests: unknown[]; writeControl?: unknown }[], server: null as Server | null, document: fixture as unknown };

function startGoogle(): Promise<string> {
  google.server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      response.setHeader("Content-Type", "application/json");
      if (request.headers.authorization !== "Bearer token-for-ana@example.com") {
        response.statusCode = 403;
        response.end(JSON.stringify({ error: { message: "The caller does not have permission" } }));
      } else if (request.method === "POST") {
        google.batches.push(JSON.parse(body));
        response.end(JSON.stringify({ replies: [], writeControl: { requiredRevisionId: "rev-2" } }));
      } else response.end(JSON.stringify(google.document));
    });
  });
  return new Promise((resolve) => google.server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(google.server!.address() as AddressInfo).port}`)));
}

test.afterEach(() => {
  google.document = fixture;
});

/** The fixture with its own named styles, and smart chips and styled text in the paragraphs it gained last. */
function withChips() {
  const copy = structuredClone(fixture) as typeof fixture & { tabs: { documentTab: { namedStyles?: unknown; body: { content: unknown[] } } }[] };
  const tab = copy.tabs[0]!;
  tab.documentTab.namedStyles = {
    styles: [
      { namedStyleType: "NORMAL_TEXT", textStyle: { bold: false, italic: false, underline: false, strikethrough: false, foregroundColor: { color: { rgbColor: {} } }, fontSize: { magnitude: 11, unit: "PT" }, weightedFontFamily: { fontFamily: "Arial", weight: 400 } } },
      { namedStyleType: "HEADING_1", textStyle: { foregroundColor: { color: { rgbColor: { red: 1, green: 0.33333334, blue: 0.050980393 } } }, fontSize: { magnitude: 23, unit: "PT" }, weightedFontFamily: { fontFamily: "Plus Jakarta Sans", weight: 500 } } },
      { namedStyleType: "HEADING_6", textStyle: { italic: true, fontSize: { magnitude: 11, unit: "PT" } } },
    ],
  };
  tab.documentTab.body.content.push(
    {
      startIndex: 118,
      endIndex: 139,
      paragraph: {
        elements: [
          { startIndex: 118, endIndex: 131, textRun: { content: "Reviewed by: ", textStyle: { bold: true, foregroundColor: { color: { rgbColor: { red: 0.043137256, green: 0.34117648, blue: 0.8156863 } } }, fontSize: { magnitude: 10, unit: "PT" }, weightedFontFamily: { fontFamily: "Plus Jakarta Sans", weight: 500 } } } },
          { startIndex: 131, endIndex: 132, person: { personProperties: { name: "Ana Example", email: "ana@example.com" } } },
          { startIndex: 132, endIndex: 134, textRun: { content: ", ", textStyle: {} } },
          { startIndex: 134, endIndex: 135, dateElement: { dateElementProperties: { displayText: "Nov 20, 2026" } } },
          { startIndex: 135, endIndex: 137, textRun: { content: ", ", textStyle: {} } },
          { startIndex: 137, endIndex: 138, richLink: { richLinkProperties: { title: "Advisory 2026-1025", uri: "https://docs.google.com/document/d/1other/edit" } } },
          { startIndex: 138, endIndex: 139, textRun: { content: "\n", textStyle: {} } },
        ],
        paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
      },
    },
    {
      startIndex: 139,
      endIndex: 141,
      paragraph: {
        elements: [
          { startIndex: 139, endIndex: 140, person: { suggestedDeletionIds: ["suggest.gone"], personProperties: { name: "Old Name", email: "old@example.com" } } },
          { startIndex: 140, endIndex: 141, textRun: { content: "\n", textStyle: {} } },
        ],
        paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
      },
    },
    {
      startIndex: 141,
      endIndex: 148,
      paragraph: {
        elements: [
          { startIndex: 141, endIndex: 146, textRun: { content: "Note ", textStyle: {} } },
          { startIndex: 146, endIndex: 147, richLink: { richLinkProperties: { title: "Impact assessment for every product line, with the timeline, the owners and the plan for telling customers", uri: "https://docs.google.com/document/d/1long/edit" } } },
          { startIndex: 147, endIndex: 148, textRun: { content: "\n", textStyle: {} } },
        ],
        paragraphStyle: { namedStyleType: "HEADING_6" },
      },
    },
  );
  return copy;
}

/** The fixture with collaborators' suggestions of style: “Budget: ” in p5 made italic, and p1 made a Heading 2. */
function withStyleSuggestions() {
  const copy = structuredClone(fixture);
  const [, heading, , , , , budget] = copy.tabs[0]!.documentTab.body.content as { paragraph?: { suggestedParagraphStyleChanges?: unknown; elements: { textRun?: { suggestedTextStyleChanges?: unknown } }[] } }[];
  heading!.paragraph!.suggestedParagraphStyleChanges = { "suggest.heading": { paragraphStyle: { namedStyleType: "HEADING_2" } } };
  budget!.paragraph!.elements[0]!.textRun!.suggestedTextStyleChanges = { "suggest.italic": { textStyle: { italic: true }, textStyleSuggestionState: { italicSuggested: true } } };
  return copy;
}

const prompts = () => readFileSync(join(host.root, "prompts"), "utf8");
const view = (page: Page): FrameLocator => page.frameLocator(".canvas-panel:visible .canvas-frame.app iframe");
const tool = (conversation: string, name: string, args: Record<string, unknown>) => mirador.callCanvasTool(host, conversation, name, args);

test.beforeAll(async () => {
  const { TestHost, writeBunProgram } = (await import(join(miradorDir, "e2e", "test-host.ts"))) as TestHostModule;
  mirador = (await import(join(miradorDir, "e2e", "helpers.ts"))) as Helpers;
  const apiUrl = await startGoogle();
  gcloud = fakeGcloud(["ana@example.com"]);
  host = new TestHost({ fakePrograms: true, environment: { GOOGLE_DOCS_API_URL: apiUrl, GOOGLE_DOCS_GCLOUD: gcloud.program } });
  writeBunProgram(host.fakeProgramsDir, "opencode", join(miradorDir, "e2e", "fake-acp-agent.ts"), { FAKE_ACP_PROMPTS: join(host.root, "prompts") });
  writeFileSync(join(host.root, "prompts"), "");
  mkdirSync(join(host.dataDir, "plugins"), { recursive: true });
  symlinkSync(pluginDir, join(host.dataDir, "plugins", "google-docs"));
  await host.start();
});
test.afterAll(async () => {
  await host?.stop();
  await host?.cleanUp();
  google.server?.close();
});

/** The tests share one host, which keeps the workspace and the profile the first one added. */
let workspaceAdded = false;

async function startWithTheAgent(page: Page) {
  await mirador.signIn(page, host);
  if (!workspaceAdded) {
    await mirador.addWorkspace(page, host.projectDir);
    const profiles = await mirador.createProfile(page, profileName, "", "", "opencode");
    await profiles.getByRole("button", { name: "Close" }).click();
    workspaceAdded = true;
  }
  await page.getByLabel("Agent", { exact: true }).selectOption({ label: `${profileName} · opencode` });
  const previousUrl = page.url();
  await page.getByRole("button", { name: "+ New conversation" }).click();
  await expect(page).not.toHaveURL(previousUrl);
  const conversation = page.url().match(/#\/c\/(.+)$/)![1]!;
  await mirador.sendMessage(page, "Start");
  await expect(page.locator(".chat-header:visible .badge")).toHaveText("idle", { timeout: 60_000 });
  return conversation;
}

const tab = (page: Page, title: string) => view(page).getByRole("tab", { name: new RegExp(`^${title}`) }).click();

/** Opens a sidebar card, unless it is open already. */
async function open(card: ReturnType<FrameLocator["locator"]>) {
  const head = card.locator(".card-head");
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
}

/** Selects as a drag would, from the start of `from`'s text in its paragraph to the end of `to`'s text in its own, then lets go. */
async function selectAcross(page: Page, from: [block: string, text: string], to: [block: string, text: string]) {
  await view(page)
    .locator(".page")
    .evaluate((page, [from, to]) => {
      const point = ([block, wanted]: string[], atEnd: boolean) => {
        const paragraph = page.querySelector(`[data-block="${block}"]`)!;
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent!.indexOf(wanted);
          if (at !== -1 && !node.parentElement!.closest("ins")) return { node, offset: atEnd ? at + wanted.length : at };
        }
        throw new Error(`${wanted} isn't in one piece of ${paragraph.textContent}`);
      };
      const start = point(from, false);
      const end = point(to, true);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      end.node.parentElement!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    }, [from, to]);
}

const select = (page: Page, block: string, text: string) => selectAcross(page, [block, text], [block, text]);

/** Selects text as a phone's long press and handles do: the page hears no pointer let go, only the selection changing. */
async function selectByHandles(page: Page, block: string, text: string) {
  await view(page)
    .locator(`[data-block="${block}"]`)
    .evaluate((paragraph, text) => {
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(text);
        if (at === -1) continue;
        getSelection()!.setBaseAndExtent(node, at, node, at + text.length);
        return;
      }
      throw new Error(`${text} isn't in one piece of ${paragraph.textContent}`);
    }, text);
}

/** A paragraph's text in each of the next `frames` frames, found afresh each time in case it is drawn again. */
async function textOverFrames(paragraph: Locator, frames: number) {
  return paragraph.evaluate(async (element: HTMLElement, frames) => {
    const selector = `[data-block="${element.dataset.block}"]`;
    const texts: string[] = [];
    for (const _ of Array(frames)) {
      texts.push(element.ownerDocument.querySelector(selector)?.textContent ?? "");
      await new Promise(requestAnimationFrame);
    }
    return texts;
  }, frames);
}

/** Puts the caret right after `text` in a paragraph, as a click there would, ready to type. */
async function caretAfter(page: Page, block: string, text: string) {
  await view(page)
    .locator(`[data-block="${block}"]`)
    .evaluate((paragraph: HTMLElement, wanted) => {
      paragraph.focus();
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(wanted);
        if (at === -1 || node.parentElement!.closest("ins")) continue;
        getSelection()!.collapse(node, at + wanted.length);
        return;
      }
      throw new Error(`${wanted} isn't in one piece of ${paragraph.textContent}`);
    }, text);
}

test.describe("in a wide canvas panel", () => {
  test.use({ viewport: { width: 2400, height: 1000 } });

test("the agent proposes edits to a Google doc shown in Mirador; you select text to ask for more and comment, approve each, and send them as suggestions", async ({ page }) => {
  const conversation = await startWithTheAgent(page);

  await test.step("the agent links the doc and reads it; the view shows it as a doc, with its comments", async () => {
    expect(await tool(conversation, "app_open", { app: "google-docs", file: "launch-plan.gdoc" })).toContain("No doc is linked yet.");
    expect(await tool(conversation, "apply", { op: { op: "link", url: URL } })).toContain('run the task "pull"');
    expect(await tool(conversation, "app_run", { task: "pull" })).toContain("Read “Launch plan” as ana@example.com: 8 blocks, 2 comment threads, 1 open suggestion.");
    await expect(view(page).locator("h1")).toHaveText("Launch plan");
    await expect(view(page).locator('[data-block="p2"] .bold')).toHaveText("launch");
    await expect(view(page).locator("table td")).toHaveText(["Risk", "Low"]);
    const thread = view(page).locator('.thread[data-thread="doco.thread1"]');
    await expect(view(page).getByRole("tab", { selected: true })).toHaveText("Comments 1");
    await expect(thread).toContainText("Ana Which launch? · 1 reply");
    await expect(thread.getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);
    await expect(view(page).locator('.thread[data-thread="doco.old"]')).toHaveCount(0);
    await view(page).getByRole("button", { name: "Show resolved (1)" }).click();
    await expect(view(page).locator('.thread[data-thread="doco.old"]')).toContainText("Is Q3 firm?");
    await view(page).getByRole("button", { name: "Hide resolved" }).click();
    await expect(view(page).locator(".mark-thread")).toHaveText("launch");
    expect(await tool(conversation, "app_state", {})).toContain("p2 The launch is planned by Q3 🚀.");
  });

  await test.step("the agent proposes a rewrite; it shows in the text and waits, and the agent can't approve or send it", async () => {
    expect(await tool(conversation, "apply", { op: { op: "replace", block: "p2", quote: "by Q3", with: "by the end of October" } })).toContain("Proposed c1");
    await expect(view(page).locator('[data-block="p2"] .mark-deleted')).toHaveText("by Q3");
    await expect(view(page).locator('[data-block="p2"] ins')).toHaveText("by the end of October");
    await expect(view(page).getByRole("tab", { selected: true })).toHaveText("To send 1");
    await expect(view(page).locator('.change[data-change="c1"] .mini-del')).toHaveText("by Q3");
    await expect(view(page).locator('.change[data-change="c1"] .mini-ins')).toHaveText("by the end of October");
    expect(await tool(conversation, "apply", { op: { op: "approve", change: "c1" } })).toContain("Only the user can approve a change, in the view.");
    expect(await tool(conversation, "app_run", { task: "push" })).toContain("Only the user sends changes to Google Docs");
    await expect(view(page).locator(".task")).toHaveText("The agent asked to send the changes. Look them over, then press Send.");
    await expect(view(page).locator(".problem")).toHaveCount(0);
    expect(google.batches).toEqual([]);
  });

  await test.step("you select text and ask the agent to change it; the agent hears the quote, where it is and your words", async () => {
    await select(page, "p4", "We ship");
    const box = view(page).getByRole("dialog", { name: "Selected text" });
    await box.getByRole("button", { name: "Ask the agent…" }).click();
    await box.getByLabel("What should change here?").fill("Say who ships it");
    await box.getByRole("button", { name: "Ask the agent" }).click();
    await expect(box).toBeHidden();
    await expect.poll(prompts).toContain("About “We ship” in p4: Say who ships it");
    expect(prompts()).toContain('{"op":"replace","block":"p4","quote":"We ship","at":0,"with":"…"}');
  });

  await test.step("a quick rewrite asks the agent in one click", async () => {
    await select(page, "p6", "Notes by Q3");
    const box = view(page).getByRole("dialog", { name: "Selected text" });
    await box.getByRole("button", { name: "Fix grammar" }).click();
    await expect(box).toBeHidden();
    await expect.poll(prompts).toContain("About “Notes by Q3” in p6: Fix the grammar, spelling and punctuation; change nothing else.");
  });

  await test.step("you select across paragraphs and ask the agent about all of it; a comment needs one paragraph", async () => {
    await selectAcross(page, ["p4", "review by Q3."], ["p5", "Budget:"]);
    const box = view(page).getByRole("dialog", { name: "Selected text" });
    await expect(box.getByRole("button", { name: "Comment…" })).toBeDisabled();
    await box.getByRole("button", { name: "Ask the agent…" }).click();
    await expect(box.locator(".quote")).toHaveText("“review by Q3. ¶ Budget:”");
    await box.getByLabel("What should change here?").fill("Merge these into one sentence");
    await expect(box.getByRole("button", { name: "Comment" })).toBeDisabled();
    await expect(box).toContainText("A comment goes on text in one paragraph.");
    await box.getByRole("button", { name: "Ask the agent" }).click();
    await expect(box).toBeHidden();
    await expect.poll(prompts).toContain("About the text from p4 through p5:\n- p4: “review by Q3.”\n- p5: “Budget:”\nMerge these into one sentence\nPropose it with apply, one change per paragraph");
  });

  await test.step("you comment on a selection and reply to a thread; both are yours, so they're approved already", async () => {
    await select(page, "p2", "planned");
    const box = view(page).getByRole("dialog", { name: "Selected text" });
    await box.getByRole("button", { name: "Comment…" }).click();
    await box.getByLabel("Add a comment").fill("Planned by whom?");
    await box.getByRole("button", { name: "Comment" }).click();
    await expect(view(page).locator('.change[data-change="c2"]')).toContainText("Comment on “planned”: “Planned by whom?”");
    await expect(view(page).locator('.change[data-change="c2"] .badge')).toHaveText("Approved");
    await view(page).locator(".mark-thread").click();
    await expect(view(page).getByRole("tab", { selected: true })).toHaveText("Comments 1");
    const thread = view(page).locator('.thread[data-thread="doco.thread1"]');
    await expect(thread.locator(".card-head")).toHaveAttribute("aria-expanded", "true");
    await thread.getByRole("button", { name: "Reply", exact: true }).click();
    await thread.getByLabel("Reply").fill("The spring launch, yes.");
    await thread.getByRole("button", { name: "Reply and resolve" }).click();
    await expect(thread).toContainText("Resolved in c3, not sent yet");
    await expect(thread).toContainText("Reply waiting in c3");
    await tab(page, "To send");
    await expect(view(page).locator('.change[data-change="c3"]')).toContainText("Reply on “launch”");
    await expect(view(page).locator('.change[data-change="c3"]')).toContainText("“The spring launch, yes.” (and resolve)");
  });

  await test.step("you ask the agent to reply to a thread; it hears the thread and what the reply should say", async () => {
    await tab(page, "Comments");
    const thread = view(page).locator('.thread[data-thread="doco.thread1"]');
    await open(thread);
    await thread.getByRole("button", { name: "Ask the agent to reply" }).click();
    await thread.getByLabel("What should the reply say?").fill("Say it's the spring one, and thank Ana");
    await thread.getByRole("button", { name: "Ask the agent", exact: true }).click();
    await expect(thread).toContainText("Asked the agent; its reply shows in To send.");
    await expect.poll(prompts).toContain("Write a reply to comment thread doco.thread1 on “launch”:\n- Ana: “Which launch?”\n- Ben: “The spring one.”\nWhat the reply should say: Say it's the spring one, and thank Ana");
    expect(prompts()).toContain('{"op":"reply","thread":"doco.thread1","text":"…","resolve":false}');
  });

  await test.step("you approve the agent's change and send everything; it lands as suggestions and comments", async () => {
    await expect(view(page).getByRole("button", { name: "Send to Google Docs (2)" })).toBeVisible();
    await tab(page, "To send");
    await view(page).locator('.change[data-change="c1"]').getByRole("button", { name: "Approve" }).click();
    await view(page).getByRole("button", { name: "Send to Google Docs (3)" }).click();
    await expect(view(page).locator(".task.done")).toHaveText("Sent c2, c3, c1; the edits are suggestions in the doc now.");
    await expect(view(page).locator(".change")).toHaveCount(0);
    expect(google.batches).toEqual([
      {
        requests: [
          { insertComment: { content: "Planned by whom?", range: { startIndex: 27, endIndex: 34, tabId: "t.0" } } },
          { addCommentReply: { commentId: "doco.thread1", post: { content: "The spring launch, yes." } } },
          { addCommentReply: { commentId: "doco.thread1", post: { commentAction: "RESOLVE" } } },
        ],
      },
      {
        requests: [
          { deleteContentRange: { range: { startIndex: 35, endIndex: 40, tabId: "t.0" } } },
          { insertText: { location: { index: 35, tabId: "t.0" }, text: "by the end of October" } },
        ],
        writeControl: { writeMode: "SUGGEST", targetRevisionId: "rev-1" },
      },
    ]);
    expect(await tool(conversation, "app_state", {})).toContain("No pending changes.");
  });

  await test.step("you drop one of the agent's changes and approve all the others at once", async () => {
    google.batches.length = 0;
    await tool(conversation, "apply", { op: { op: "delete", block: "p1", quote: " plan" } });
    await tool(conversation, "apply", { op: { op: "insert", block: "p3", after: "Ana", text: " and Ben" } });
    await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes", with: "Open questions" } });
    await view(page).locator('.change[data-change="c4"]').getByRole("button", { name: "Drop" }).click();
    await expect(view(page).locator(".change")).toHaveCount(2);
    await view(page).getByRole("button", { name: "Approve all" }).click();
    await expect(view(page).locator(".change .badge")).toHaveText(["Approved", "Approved"]);
    await expect(view(page).getByRole("button", { name: "Approve all" })).toBeHidden();
    await view(page).getByRole("button", { name: "Send to Google Docs (2)" }).click();
    await expect(view(page).locator(".task.done")).toHaveText("Sent c5, c6; the edits are suggestions in the doc now.");
    expect(google.batches.map(({ requests }) => requests)).toEqual([
      [
        { insertText: { location: { index: 57, tabId: "t.0" }, text: " and Ben" } },
        { deleteContentRange: { range: { startIndex: 1, endIndex: 6, tabId: "t.1" } } },
        { insertText: { location: { index: 1, tabId: "t.1" }, text: "Open questions" } },
      ],
    ]);
  });

  await test.step("you accept a suggestion in the doc and ask the agent to reply to it; Send accepts it in Docs", async () => {
    google.batches.length = 0;
    await tab(page, "Suggestions");
    const suggestion = view(page).locator('.suggestion[data-suggestion="suggest.a"]');
    await expect(suggestion).toContainText("Ben");
    await expect(suggestion).toContainText("Replace: “5k” with “10k”");
    await open(suggestion);
    await suggestion.hover();
    await expect(view(page).locator('[data-block="p5"] .focused')).toHaveText(["10k", "5k"]);
    await suggestion.getByRole("button", { name: "Ask the agent to reply" }).click();
    await suggestion.getByLabel("What should the reply say?").fill("Say 10k is fine");
    await suggestion.getByRole("button", { name: "Ask the agent", exact: true }).click();
    await expect.poll(prompts).toContain("Write a reply to Ben's suggestion suggest.a (Replace: “5k” with “10k”):\nWhat the reply should say: Say 10k is fine");
    expect(prompts()).toContain('{"op":"reply","thread":"suggest.a","text":"…"}');
    await suggestion.getByRole("button", { name: "Accept" }).click();
    await expect(suggestion).toHaveCount(0);
    await expect(view(page).getByRole("tab", { name: /^Suggestions/ })).toHaveText("Suggestions 0");
    await expect(view(page).getByRole("button", { name: "Show decided (1)" })).toBeVisible();
    await tab(page, "To send");
    await expect(view(page).locator('.change[data-change="c7"]')).toContainText("Accept: Replace: “5k” with “10k”");
    await view(page).locator('.change[data-change="c7"]').getByRole("button", { name: "Drop" }).click();
    await tab(page, "Suggestions");
    await open(suggestion);
    await suggestion.getByRole("button", { name: "Accept" }).click();
    await expect(suggestion).toHaveCount(0);
    await tab(page, "To send");
    await expect(view(page).locator('.change[data-change="c8"]')).toContainText("Accept: Replace: “5k” with “10k”");
    await view(page).getByRole("button", { name: "Send to Google Docs (1)" }).click();
    await expect(view(page).locator(".task.done")).toHaveText("Sent c8.");
    expect(google.batches).toEqual([{ requests: [{ acceptSuggestion: { suggestionId: "suggest.a" } }] }]);
  });

  await test.step("you type in the doc; leaving the paragraph makes one change, and typing there again updates it", async () => {
    google.batches.length = 0;
    const p4 = view(page).locator('[data-block="p4"]');
    await expect(view(page).locator('[data-block="p5"]')).toHaveAttribute("contenteditable", "false");
    await caretAfter(page, "p4", "ship");
    await page.keyboard.type(" soon");
    await expect(view(page).locator(".draft")).toHaveText("Will send: insert “soon ” after “ship ” in p4");
    await view(page).locator("h2").click();
    await expect(view(page).locator(".draft")).toHaveCount(0);
    await expect(view(page).locator(".change")).toHaveCount(1);
    await expect(view(page).locator(".change .mini-ins")).toHaveText("soon ");
    await expect(p4).toHaveText("We ship soon by Q3 and review by Q3.");
    await expect(p4.locator(".added.mine")).toHaveText("soon ");
    await caretAfter(page, "p4", "soon");
    await page.keyboard.type("er");
    await view(page).locator("h2").click();
    await expect(view(page).locator(".change")).toHaveCount(1);
    await expect(view(page).locator('.change[data-change="c10"] .mini-ins')).toHaveText("sooner ");
    await expect(view(page).locator('.change[data-change="c10"] .badge')).toHaveText("Approved");
  });

  await test.step("Enter starts a new paragraph, and typing over the agent's change is refused with a note", async () => {
    await caretAfter(page, "p6", "by Q3");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Ask Ben");
    await view(page).locator("h2").click();
    await expect(view(page).locator('.change[data-change="c11"] .mini-ins')).toHaveText(" ↵ Ask Ben");
    await view(page).locator('.change[data-change="c11"]').getByRole("button", { name: "Drop" }).click();
    await tool(conversation, "apply", { op: { op: "replace", block: "p2", quote: "planned", with: "set" } });
    await expect(view(page).locator('[data-block="p2"] .mark-deleted')).toHaveText("planned");
    await caretAfter(page, "p2", "plan");
    await page.keyboard.type("s");
    await expect(view(page).locator(".draft.refused")).toHaveText("The agent's change c12 is on this text: approve or drop it first, then type here.");
    await view(page).locator("h2").click();
    await expect(view(page).locator(".problem")).toHaveText("The agent's change c12 is on this text: approve or drop it first, then type here. OK");
    await expect(view(page).locator('[data-block="p2"]')).not.toContainText("plans");
    await view(page).getByRole("button", { name: "OK" }).click();
    await view(page).locator('.change[data-change="c12"]').getByRole("button", { name: "Drop" }).click();
  });

  await test.step("you review beside the text: the stepper opens each change in turn, with Approve and Drop next to it", async () => {
    await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes", with: "Questions" } });
    await view(page).getByRole("button", { name: "Next change" }).click();
    await expect(view(page).locator(".stepper")).toContainText("c10 · 1 of 2");
    await expect(view(page).locator('.change[data-change="c10"]')).toHaveClass(/open/);
    await expect(view(page).getByRole("dialog", { name: "Change c10" })).toContainText("c10 · You");
    await view(page).getByRole("button", { name: "Next change" }).click();
    await expect(view(page).locator(".stepper")).toContainText("c13 · 2 of 2");
    const beside = view(page).getByRole("dialog", { name: "Change c13" });
    await expect(beside).toContainText("c13 · Agent");
    await beside.getByRole("button", { name: "Approve" }).click();
    await expect(beside.getByRole("button", { name: "Undo approval" })).toBeVisible();
    await expect(view(page).locator('.change[data-change="c13"] .badge')).toHaveText("Approved");
  });

  await test.step("with direct edits on, Send puts your edit straight into the doc, then the agent's as a suggestion", async () => {
    await view(page).getByRole("button", { name: "More" }).click();
    const direct = view(page).getByRole("menu").getByLabel("My edits go in directly, not as suggestions");
    await direct.click();
    await expect(direct).toBeChecked();
    await view(page).getByRole("button", { name: "More" }).click();
    await expect(view(page).getByRole("menu")).toBeHidden();
    await expect(view(page).locator('.change[data-change="c10"] .badge.direct')).toHaveText("Goes in directly");
    await expect(view(page).locator('.change[data-change="c13"] .badge.direct')).toHaveCount(0);
    await view(page).getByRole("button", { name: "Send to Google Docs (2)" }).click();
    await expect(view(page).locator(".task.done")).toHaveText("Sent c10, c13; c10 is in the doc; c13 is a suggestion.");
    expect(google.batches).toEqual([
      { requests: [{ insertText: { location: { index: expect.any(Number), tabId: "t.0" }, text: "sooner " } }], writeControl: { targetRevisionId: "rev-1" } },
      { requests: expect.arrayContaining([{ insertText: { location: { index: 1, tabId: "t.1" }, text: "Questions" } }]), writeControl: { writeMode: "SUGGEST", targetRevisionId: "rev-1" } },
    ]);
  });

  await test.step("what the agent proposes while you're on another tab is marked new on To send until you look", async () => {
    await tab(page, "Comments");
    await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes", with: "Open notes" } });
    const toSend = view(page).getByRole("tab", { name: /^To send/ });
    await expect(toSend.locator(".new")).toHaveText("1 new");
    await toSend.click();
    await expect(toSend.locator(".new")).toHaveCount(0);
    await tab(page, "Comments");
    await expect(toSend.locator(".new")).toHaveCount(0);
  });

  await test.step("To send shows the agent's changes or yours; Approve all and the stepper follow what it shows", async () => {
    await tab(page, "To send");
    await select(page, "p4", "review");
    const box = view(page).getByRole("dialog", { name: "Selected text" });
    await box.getByRole("button", { name: "Comment…" }).click();
    await box.getByLabel("Add a comment").fill("Who reviews?");
    await box.getByRole("button", { name: "Comment", exact: true }).click();
    await view(page).getByRole("button", { name: /^Agent/ }).click();
    await expect(view(page).locator(".change")).toHaveCount(1);
    await expect(view(page).locator(".change .mini-del")).toHaveText("Notes");
    await expect(view(page).locator(".change .mini-ins")).toHaveText("Open notes");
    await expect(view(page).locator(".stepper")).toContainText("1 to review");
    await view(page).getByRole("button", { name: "Approve all the agent's" }).click();
    await expect(view(page).locator(".change .badge")).toHaveText("Approved");
    await view(page).getByRole("button", { name: /^You/ }).click();
    await expect(view(page).locator(".change")).toContainText("Comment on “review”: “Who reviews?”");
    await view(page).getByRole("button", { name: /^Agent/ }).click();
    await tool(conversation, "apply", { op: { op: "drop", change: "c14" } });
    await expect(view(page).locator(".author-filter")).toHaveCount(0);
    await expect(view(page).locator(".change")).toContainText("Comment on “review”");
    await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes", with: "Open notes" } });
    await view(page).getByRole("button", { name: /^All/ }).click();
    await expect(view(page).locator(".change")).toHaveCount(2);
    await expect(view(page).getByRole("button", { name: "Send to Google Docs (1)" })).toBeVisible();
  });

  await test.step("you type on an empty line, and it's written there", async () => {
    await tab(page, "To send");
    await view(page).locator('[data-block="p7"]').click();
    await page.keyboard.type("Ask Ben");
    await expect(view(page).locator(".draft")).toHaveText("Will send: write “Ask Ben” in the empty paragraph p7");
    await view(page).locator("h2").click();
    await expect(view(page).locator(".change").last().locator(".mini-ins")).toHaveText("Ask Ben");
    await expect(view(page).locator('[data-block="p7"]')).toHaveText("Ask Ben");
  });

  await test.step("the agent can't propose a change over text another pending one changes", async () => {
    expect(await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes by", with: "Notes from" } })).toContain("already changes this text (replace “Notes” in p6 with “Open notes”): drop it first, or make one change that covers both.");
  });

  await test.step("you sign in another Google account from the view", async () => {
    writeFileSync(join(gcloud.folder, "next-sign-in"), "ana@work.example.com\n");
    await view(page).getByRole("button", { name: "More" }).click();
    await view(page).getByRole("menu").getByRole("button", { name: "Sign in a Google account" }).click();
    await expect(view(page).locator(".task.done")).toHaveText("Signed in: ana@example.com, ana@work.example.com.");
  });

  await test.step("keys review the changes: K opens the last, A approves it, D drops it, and none of them act while you type", async () => {
    const proposed = await tool(conversation, "apply", { op: { op: "replace", block: "p5", quote: "Budget", with: "Costs" } });
    const id = proposed.match(/Proposed (c\d+)/)![1]!;
    const card = view(page).locator(`.change[data-change="${id}"]`);
    await expect(view(page).locator(".keys")).toHaveText("J and K step through the changes, A approves, D drops");
    await caretAfter(page, "p4", "review");
    await page.keyboard.press("k");
    await expect(view(page).locator(".draft")).toContainText("Will send");
    await expect(view(page).locator(".stepper")).not.toContainText(`${id} ·`);
    await page.keyboard.press("Backspace");
    await view(page).locator("h2").click();
    await expect(view(page).locator(".draft")).toHaveCount(0);
    await page.keyboard.press("k");
    await expect(view(page).locator(".stepper")).toContainText(`${id} ·`);
    await expect(card).toHaveClass(/open/);
    await page.keyboard.press("a");
    await expect(card.locator(".badge")).toHaveText("Approved");
    await page.keyboard.press("d");
    await expect(card).toHaveCount(0);
  });
});

  test("collaborators' suggestions of style are marked and open their cards; the agent's changes of style show in the doc as made, and go to Google Docs as suggestions of style", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    google.document = withStyleSuggestions();
    await tool(conversation, "app_open", { app: "google-docs", file: "styles.gdoc" });
    await tool(conversation, "apply", { op: { op: "link", url: URL } });
    await tool(conversation, "app_run", { task: "pull" });
    const described = await tool(conversation, "app_state", {});
    expect(described).toContain("p1 [Heading 1] Launch plan (style suggestion suggest.heading)");
    expect(described).toContain("p5 [~Budget: ~][+10k+][-5k-]");
    expect(described).toContain("p2 The launch is planned by Q3 🚀.\n  styles: bold “launch”");

    await expect(view(page).locator('[data-block="p1"]')).toHaveClass(/their-paragraph-restyle/);
    await expect(view(page).locator('[data-block="p1"]')).toHaveAttribute("contenteditable", "false");
    await expect(view(page).locator('[data-block="p5"] .their-restyle')).toHaveText("Budget: ");
    await view(page).locator('[data-block="p5"] .their-restyle').click();
    const suggestion = view(page).locator('.suggestion[data-suggestion="suggest.italic"]');
    await expect(suggestion).toContainText("A change of style");
    await expect(suggestion.getByRole("button", { name: "Accept" })).toBeVisible();
    await expect(suggestion.getByRole("button", { name: "Reject" })).toBeVisible();
    expect(await tool(conversation, "apply", { op: { op: "format", block: "p4", quote: "review", bold: true, link: "https://example.com/review" } })).toContain("Proposed c1: make “review” in p4 bold, a link to https://example.com/review.");
    expect(await tool(conversation, "apply", { op: { op: "paragraph", block: "p4", style: "HEADING_2" } })).toContain("Proposed c2: make p4 Heading 2.");
    expect(await tool(conversation, "apply", { op: { op: "paragraph", block: "p5", list: "numbered" } })).toContain("Proposed c3: make p5 a numbered list item.");
    expect(await tool(conversation, "apply", { op: { op: "format", block: "p4", quote: "review by", italic: true } })).toContain("c1 already changes this text");

    const p4 = view(page).locator('[data-block="p4"]');
    await expect(p4).toHaveJSProperty("tagName", "H2");
    await expect(p4).toHaveClass(/restyled/);
    await expect(p4.locator(".mark-formatted")).toHaveText("review");
    await expect(p4.locator(".mark-formatted")).toHaveClass(/bold/);
    await expect(p4.locator(".mark-formatted")).toHaveAttribute("title", "https://example.com/review");
    await expect(view(page).locator('[data-block="p5"]')).toHaveClass(/numbered/);
    await expect(view(page).locator('[data-block="p5"]')).toHaveAttribute("data-number", "1");
    await tab(page, "To send");
    await expect(view(page).locator('.change[data-change="c2"]')).toContainText("Make “We ship by Q3 and review by Q3.” Heading 2");
    await p4.locator(".mark-formatted").click();
    await expect(view(page).locator('.change[data-change="c1"] .card-head')).toHaveAttribute("aria-expanded", "true");

    google.batches.length = 0;
    await view(page).getByRole("button", { name: "Approve all" }).click();
    await view(page).getByRole("button", { name: "Send to Google Docs (3)" }).click();
    await expect(view(page).locator(".task.done")).toHaveText("Sent c1, c2, c3; the edits are suggestions in the doc now.");
    expect(google.batches).toEqual([
      {
        requests: [
          { updateTextStyle: { range: { startIndex: 90, endIndex: 96, tabId: "t.0" }, textStyle: { bold: true, link: { url: "https://example.com/review" } }, fields: "bold,link" } },
          { updateParagraphStyle: { range: { startIndex: 72, endIndex: 73, tabId: "t.0" }, paragraphStyle: { namedStyleType: "HEADING_2" }, fields: "namedStyleType" } },
          { createParagraphBullets: { range: { startIndex: 104, endIndex: 105, tabId: "t.0" }, bulletPreset: "NUMBERED_DECIMAL_ALPHA_ROMAN" } },
        ],
        writeControl: { writeMode: "SUGGEST", targetRevisionId: "rev-1" },
      },
    ]);

    await test.step("you make a selection bold, italic, a link or a heading from the box; pressing Bold again takes it back", async () => {
      const box = view(page).getByRole("dialog", { name: "Selected text" });
      await select(page, "p2", "planned");
      await expect(box.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "false");
      await box.getByRole("button", { name: "Bold" }).click();
      const change = view(page).locator(".change").filter({ hasText: "“planned”" });
      await expect(change).toContainText("Make “planned” bold");
      await expect(change.locator(".badge")).toHaveText("Approved");
      await expect(view(page).locator('[data-block="p2"] .mark-formatted.mine')).toHaveClass(/bold/);
      await select(page, "p2", "planned");
      await box.getByRole("button", { name: "Italic" }).click();
      await expect(change).toContainText("Make “planned” bold, italic");
      await select(page, "p2", "planned");
      await expect(box.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
      await box.getByRole("button", { name: "Bold" }).click();
      await expect(change).toContainText("Make “planned” italic");
      await select(page, "p2", "planned");
      await box.getByRole("button", { name: "Link…" }).click();
      await box.getByLabel("Link to").fill("https://example.com/plan");
      await box.getByLabel("Link to").press("Enter");
      await expect(change).toContainText("Make “planned” italic, a link to https://example.com/plan");
      await select(page, "p6", "Notes");
      await expect(box.getByLabel("Paragraph style")).toHaveValue("Normal text");
      await box.getByLabel("Paragraph style").selectOption("Heading 3");
      await expect(view(page).locator('[data-block="p6"]')).toHaveJSProperty("tagName", "H3");
      await expect(view(page).locator(".change").filter({ hasText: "Heading 3" })).toContainText("Make “Notes by Q3” Heading 3");
    });

    await test.step("a box button the doc can't take says why and changes nothing; ⌘B in a paragraph does nothing", async () => {
      await tool(conversation, "apply", { op: { op: "replace", block: "p4", quote: "review", with: "check" } });
      const cards = view(page).locator(".change");
      const count = await cards.count();
      await select(page, "p4", "review");
      await view(page).getByRole("dialog", { name: "Selected text" }).getByRole("button", { name: "Bold" }).click();
      await expect(view(page).getByText("already changes this text (replace “review” in p4 with “check”)")).toBeVisible();
      await expect(cards).toHaveCount(count);
      await view(page)
        .locator('[data-block="p6"]')
        .evaluate((paragraph) => {
          const bold = new InputEvent("beforeinput", { inputType: "formatBold", bubbles: true, cancelable: true });
          if (paragraph.dispatchEvent(bold)) throw new Error("⌘B went through to the page");
        });
      await select(page, "p6", "Notes");
      await view(page).locator('[data-block="p6"]').focus();
      await page.keyboard.press("ControlOrMeta+b");
      await expect(view(page).locator('[data-block="p6"] b, [data-block="p6"] strong')).toHaveCount(0);
    });
  });

  test("smart chips show their names and the doc's own colours and type show on its text", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    google.document = withChips();
    await tool(conversation, "app_open", { app: "google-docs", file: "advisory.gdoc" });
    await tool(conversation, "apply", { op: { op: "link", url: URL } });
    await tool(conversation, "app_run", { task: "pull" });

    const chips = view(page).locator('[data-block="p6"]');
    await expect(chips.locator(".chip-person")).toHaveText("Ana Example");
    await expect(chips.locator(".chip-date")).toHaveText("Nov 20, 2026");
    await expect(chips.locator(".chip-link")).toHaveText("Advisory 2026-1025");
    await expect(chips).toContainText("Reviewed by: Ana Example, Nov 20, 2026, Advisory 2026-1025");
    await expect(chips.locator(".chip-person")).toHaveAttribute("title", "mailto:ana@example.com");
    await expect(chips).toHaveAttribute("contenteditable", "true");
    await expect(chips.locator('[data-start="0"]')).toHaveCSS("color", "rgb(11, 87, 208)");
    await expect(chips.locator('[data-start="0"]')).toHaveCSS("font-weight", "700");
    await expect(chips.locator(".chip-link")).toHaveCSS("color", "rgb(11, 87, 208)");
    await expect(view(page).locator('[data-block="p1"]')).toHaveCSS("color", "rgb(255, 85, 13)");
    await expect(view(page).locator('[data-block="p2"]')).toHaveCSS("color", "rgb(0, 0, 0)");

    const gone = view(page).locator('[data-block="p7"] .chip-person');
    await expect(gone).toHaveClass(/their-deletion/);
    await expect(gone).toHaveCSS("color", "rgb(19, 115, 51)");
    await expect(gone).toHaveCSS("text-decoration-line", "line-through");

    await caretAfter(page, "p6", "Reviewed by: ");
    await page.keyboard.type("Re: ");
    await view(page).locator("h2").click();
    await expect(view(page).locator(".change").last().locator(".mini-ins")).toHaveText("Re: ");
    await expect(chips).toHaveText("Reviewed by: Re: Ana Example, Nov 20, 2026, Advisory 2026-1025");

    expect(await tool(conversation, "apply", { op: { op: "paragraph", block: "p6", style: "HEADING_1" } })).toContain("make p6 Heading 1");
    await expect(chips).toHaveJSProperty("tagName", "H1");
    await expect(chips).toHaveCSS("color", "rgb(255, 85, 13)");

    const note = view(page).locator('[data-block="p8"]');
    const [chipBox, noteBox] = [await note.locator(".chip-link").boundingBox(), await note.boundingBox()];
    expect(chipBox!.x + chipBox!.width).toBeLessThanOrEqual(noteBox!.x + noteBox!.width + 0.5);

    const box = view(page).getByRole("dialog", { name: "Selected text" });
    await expect(note.locator('[data-start="0"]')).toHaveCSS("font-style", "italic");
    await select(page, "p8", "Note");
    await expect(box.getByRole("button", { name: "Italic" })).toHaveAttribute("aria-pressed", "true");
    await box.getByRole("button", { name: "Italic" }).click();
    await expect(view(page).locator(".change").filter({ hasText: "“Note”" })).toContainText("Make “Note” not italic");
    await expect(note.locator('[data-start="0"]')).toHaveCSS("font-style", "normal");

    await mirador.chooseInSettings(page, "Theme", "Dark");
    await expect(view(page).locator('[data-block="p2"]')).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(chips).toHaveCSS("color", "rgb(255, 136, 86)");
  });

  test("UX flows: mark clicks keep review keys working, Comment mode submits with ⌘↵, Preview hides deletions, U/S and shortcuts format, and banners dismiss", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    await tool(conversation, "app_open", { app: "google-docs", file: "ux.gdoc" });
    await tool(conversation, "apply", { op: { op: "link", url: URL } });
    await tool(conversation, "app_run", { task: "pull" });

    // Dismissing the task summary hides it cleanly.
    await expect(view(page).locator(".task.done")).toBeVisible();
    await view(page).getByRole("button", { name: "Dismiss" }).click();
    await expect(view(page).locator(".task.done")).toHaveCount(0);

    // Multi-tab doc renders a tab jump bar.
    const docTabs = view(page).getByRole("navigation", { name: "Document tabs" });
    await expect(docTabs.getByRole("button", { name: "Plan" })).toBeVisible();
    await expect(docTabs.getByRole("button", { name: "Notes" })).toBeVisible();

    // Clicking a marked replace blurs contentEditable so A toggles approval, D drops and advances, and Escape closes.
    await tool(conversation, "apply", { op: { op: "replace", block: "p2", quote: "by Q3", with: "by October" } });
    await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes", with: "Agenda" } });
    await expect(view(page).locator('[data-block="p2"] .diff-pair')).toHaveCount(1);
    await view(page).locator('[data-block="p2"] .mark-deleted').click();
    await expect(view(page).locator('.change[data-change="c1"]')).toHaveClass(/open/);
    await page.keyboard.press("a");
    await expect(view(page).locator('.change[data-change="c1"] .badge')).toHaveText("Approved");
    await page.keyboard.press("a");
    await expect(view(page).locator('.change[data-change="c1"] .badge')).toHaveCount(0);
    await page.keyboard.press("d");
    await expect(view(page).locator('.change[data-change="c1"]')).toHaveCount(0);
    await expect(view(page).locator('.change[data-change="c2"]')).toHaveClass(/open/);
    await page.keyboard.press("Escape");
    await expect(view(page).locator('.change[data-change="c2"]')).not.toHaveClass(/open/);

    // Preview toggle hides deleted text cleanly.
    const previewToggle = view(page).getByRole("button", { name: "Diffs on" });
    await previewToggle.click();
    await expect(view(page).getByRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "true");
    await expect(view(page).locator('[data-block="p6"] .mark-deleted')).toBeHidden();
    await view(page).getByRole("button", { name: "Preview" }).click();
    await expect(view(page).locator('[data-block="p6"] .mark-deleted')).toBeVisible();

    // Comment… enters comment mode where ⌘+Enter adds a comment rather than prompting the agent.
    const promptsBefore = prompts().length;
    await select(page, "p4", "We ship");
    const box = view(page).getByRole("dialog", { name: "Selected text" });
    await box.getByRole("button", { name: "Comment…" }).click();
    const commentField = box.getByLabel("Add a comment");
    await commentField.fill("Confirm date");
    await commentField.press("ControlOrMeta+Enter");
    await expect(box).toBeHidden();
    await expect(view(page).locator(".change").filter({ hasText: "Confirm date" })).toHaveCount(1);
    expect(prompts().length).toBe(promptsBefore);

    // Underline and Strikethrough buttons work from SelectionBox, and ⌘I toggles italic via shortcut.
    await select(page, "p4", "review");
    await box.getByRole("button", { name: "Underline" }).click();
    await expect(view(page).locator('[data-block="p4"] .mark-formatted.underline')).toHaveText("review");
    await select(page, "p4", "review");
    await box.getByRole("button", { name: "Strikethrough" }).click();
    await expect(view(page).locator('[data-block="p4"] .mark-formatted.strike')).toHaveText("review");
    await select(page, "p2", "planned");
    await view(page).locator('[data-block="p2"]').focus();
    await page.keyboard.press("ControlOrMeta+i");
    await expect(view(page).locator('[data-block="p2"] .mark-formatted.italic')).toHaveText("planned");

    // Clicking a locked paragraph with collaborator suggestions explains why and offers View suggestion.
    await view(page).locator('[data-block="p5"]').click({ position: { x: 10, y: 10 } });
    await expect(view(page).locator(".problem")).toContainText("This paragraph has suggestions in the doc");
    await view(page).getByRole("button", { name: "View suggestion" }).click();
    await expect(view(page).getByRole("tab", { selected: true })).toHaveText("Suggestions 1");
  });
});

test.describe("arrow keys", () => {
  test("move on to the next paragraph you can type in, past a table or one with suggestions, and back", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    await tool(conversation, "app_open", { app: "google-docs", file: "arrows.gdoc" });
    await tool(conversation, "apply", { op: { op: "link", url: URL } });
    await tool(conversation, "app_run", { task: "pull" });
    const typingIn = () => view(page).locator(":focus").getAttribute("data-block");
    await caretAfter(page, "p2", "Q3 🚀.");
    await page.keyboard.press("ArrowDown");
    await expect.poll(typingIn).toBe("p3");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowDown");
    await expect.poll(typingIn).toBe("p4");
    await page.keyboard.press("ArrowUp");
    await expect.poll(typingIn).toBe("p3");
    await caretAfter(page, "p3", "Owner: Ana");
    await page.keyboard.press("ArrowRight");
    await expect.poll(typingIn).toBe("p4");
    await page.keyboard.type("Then ");
    await expect(view(page).locator('[data-block="p4"]')).toContainText("Then We ship");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(typingIn).toBe("p3");
    await caretAfter(page, "p4", "review by Q3.");
    await page.keyboard.press("ArrowRight");
    await expect.poll(typingIn).toBe("p6");
  });
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1000, height: 900 } });

  test("the doc reads first and types after the pencil; a long press asks the agent, the list is a slim bar that opens as a sheet, and the boxes sit at the bottom", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    await tool(conversation, "app_open", { app: "google-docs", file: "on-a-phone.gdoc" });
    await tool(conversation, "apply", { op: { op: "link", url: URL } });
    await tool(conversation, "app_run", { task: "pull" });
    await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes", with: "Open notes" } });
    const p4 = view(page).locator('[data-block="p4"]');

    await test.step("the doc reads edge to edge and can't be typed in until the pencil; the list is one slim bar of counts and Send", async () => {
      await expect(p4).toHaveAttribute("contenteditable", "false");
      await expect(view(page).locator(".page")).toHaveCSS("box-shadow", "none");
      await expect(view(page).getByRole("tab", { name: /^To send/ })).toHaveAttribute("aria-expanded", "false");
      await expect(view(page).getByRole("tabpanel")).toBeHidden();
      await expect(view(page).getByRole("button", { name: "Approve all" })).toBeHidden();
      await expect(view(page).getByRole("button", { name: "Send", exact: true })).toBeVisible();
      await expect(view(page).getByRole("button", { name: "Edit" })).toHaveCSS("position", "fixed");
    });

    await test.step("Read again and signing in wait in the ⋮ menu, with the account the doc was read as", async () => {
      await expect(view(page).getByRole("button", { name: "Read again" })).toBeHidden();
      await view(page).getByRole("button", { name: "More" }).tap();
      const menu = view(page).getByRole("menu");
      await expect(menu).toContainText("Read as ana@example.com");
      await menu.getByRole("button", { name: "Read again" }).tap();
      await expect(menu).toBeHidden();
      await expect(view(page).locator(".task.done")).toContainText("Read “Launch plan” as ana@example.com");
    });

    await test.step("a selection made by long press and handles offers to ask the agent, in a bar along the bottom", async () => {
      await selectByHandles(page, "p4", "We ship");
      const box = view(page).getByRole("dialog", { name: "Selected text" });
      await expect(box).toHaveCSS("position", "fixed");
      await expect(box).toHaveCSS("bottom", "0px");
      await box.getByRole("button", { name: "Shorter" }).tap();
      await expect(box).toBeHidden();
      await expect.poll(prompts).toContain("About “We ship” in p4: Make this shorter, keeping what matters.");
    });

    await test.step("tapping marked text opens the list as a sheet at its card; its tab or its handle folds it again", async () => {
      await view(page).locator('[data-block="p6"] .mark-deleted').tap();
      await expect(view(page).getByRole("tabpanel")).toBeVisible();
      await expect(view(page).locator('.change[data-change="c1"]')).toHaveClass(/open/);
      await expect(view(page).getByRole("button", { name: "Approve all" })).toBeVisible();
      await expect(view(page).getByRole("button", { name: "Edit" })).toBeHidden();
      await view(page).getByRole("tab", { name: /^To send/ }).tap();
      await expect(view(page).getByRole("tabpanel")).toBeHidden();
      await view(page).getByRole("tab", { name: /^Comments/ }).tap();
      await expect(view(page).getByRole("tabpanel", { name: "Comments" })).toBeVisible();
      await view(page).getByRole("button", { name: "Fold the list" }).tap();
      await expect(view(page).getByRole("tabpanel")).toBeHidden();
    });

    await test.step("after the pencil you type; the list steps aside, Done stays at hand above the keyboard, the note on what will be sent sits at the bottom, and Enter from a phone's keyboard starts a line", async () => {
      await view(page).getByRole("button", { name: "Edit" }).tap();
      await expect(p4).toHaveAttribute("contenteditable", "true");
      await caretAfter(page, "p4", "by Q3.");
      await page.keyboard.type(" Then");
      await expect(view(page).locator(".sidebar")).toBeHidden();
      await expect(view(page).locator(".draft")).toHaveCSS("position", "fixed");
      await expect(view(page).locator(".draft")).toHaveCSS("bottom", "0px");
      await expect(view(page).getByRole("button", { name: "Done" })).toBeVisible();
      await view(page).locator('[data-block="p6"] .mark-deleted').tap();
      expect(await textOverFrames(p4, 20)).not.toContainEqual(expect.not.stringContaining("by Q3. Then"));
      await expect(view(page).getByRole("button", { name: "Done" })).toBeVisible();
      await expect(p4.locator(".added.mine")).toHaveText(" Then");
      await caretAfter(page, "p4", "Then");
      await p4.evaluate((paragraph) => {
        const enter = new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true });
        if (paragraph.dispatchEvent(enter)) throw new Error("Enter went through to the page");
      });
      await page.keyboard.type("party");
      await view(page).getByRole("button", { name: "Done" }).tap();
      await expect(p4).toHaveAttribute("contenteditable", "false");
      await expect(view(page).locator(".sidebar")).toBeVisible();
      await view(page).getByRole("tab", { name: /^To send/ }).tap();
      await expect(view(page).locator(".change").last().locator(".mini-ins")).toHaveText(" Then ↵ party");
    });
  });
});

test.describe("in a narrow canvas panel", () => {
  test.use({ viewport: { width: 1360, height: 900 } });

  test("the list is one slim bar of counts and Send, which opens as a sheet and folds again", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    await tool(conversation, "app_open", { app: "google-docs", file: "narrow.gdoc" });
    await tool(conversation, "apply", { op: { op: "link", url: URL } });
    await tool(conversation, "app_run", { task: "pull" });
    await tool(conversation, "apply", { op: { op: "replace", block: "p6", quote: "Notes", with: "Open notes" } });
    await expect(view(page).getByRole("tab", { name: /^To send 1/ })).toBeVisible();
    await expect(view(page).getByRole("tabpanel")).toBeHidden();
    await expect(view(page).getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await view(page).getByRole("tab", { name: /^Comments/ }).click();
    await expect(view(page).getByRole("tabpanel", { name: "Comments" })).toContainText("Which launch?");
    await view(page).getByRole("button", { name: "Fold the list" }).click();
    await expect(view(page).getByRole("tabpanel")).toBeHidden();
    await expect(view(page).getByRole("button", { name: "Edit" })).toHaveCount(0);
  });
});

test.describe("before the doc is read", () => {
  test("Sign in and Read the doc wait in the view itself, signing in reads the linked doc, and a read that needs a sign-in offers one", async ({ page }) => {
    const conversation = await startWithTheAgent(page);
    writeFileSync(join(gcloud.folder, "accounts"), "");
    try {
      await tool(conversation, "app_open", { app: "google-docs", file: "first-read.gdoc" });

      await test.step("with no doc linked, Sign in is in sight and there is no ⋮ menu", async () => {
        await expect(view(page).getByRole("button", { name: "Sign in a Google account" })).toBeVisible();
        await expect(view(page).getByRole("button", { name: "More" })).toHaveCount(0);
      });

      await test.step("linked, Read the doc is in sight beside Sign in, and reading with nobody signed in says so", async () => {
        await view(page).getByLabel("Google Docs address").fill(URL);
        await view(page).getByRole("button", { name: "Link", exact: true }).click();
        await view(page).getByRole("button", { name: "Read the doc" }).click();
        await expect(view(page).locator(".problem")).toContainText("No Google account is signed in yet");
        await expect(view(page).getByRole("button", { name: "Sign in a Google account" })).toHaveCount(1);
      });

      await test.step("signing in reads the linked doc at once", async () => {
        writeFileSync(join(gcloud.folder, "next-sign-in"), "ana@example.com\n");
        await view(page).getByRole("button", { name: "Sign in a Google account" }).click();
        await expect(view(page).locator(".task.done")).toHaveText("Signed in: ana@example.com. Read “Launch plan” as ana@example.com: 8 blocks, 2 comment threads, 1 open suggestion.");
        await expect(view(page).locator("h1")).toHaveText("Launch plan");
        await expect(view(page).getByRole("button", { name: "Sign in a Google account" })).toBeHidden();
      });

      await test.step("when a session ends, the problem it makes offers Sign in beside it", async () => {
        writeFileSync(join(gcloud.folder, "expired"), "ana@example.com\n");
        await view(page).getByRole("button", { name: "More" }).click();
        await view(page).getByRole("menu").getByRole("button", { name: "Read again" }).click();
        const problem = view(page).locator(".problem");
        await expect(problem).toContainText("ana@example.com's Google sign-in has ended or needs confirming");
        writeFileSync(join(gcloud.folder, "expired"), "");
        writeFileSync(join(gcloud.folder, "next-sign-in"), "");
        await problem.getByRole("button", { name: "Sign in a Google account" }).click();
        await expect(view(page).locator(".task.done")).toHaveText("Signed in: ana@example.com.");
      });
    } finally {
      writeFileSync(join(gcloud.folder, "accounts"), "ana@example.com\n");
      writeFileSync(join(gcloud.folder, "expired"), "");
    }
  });
});
