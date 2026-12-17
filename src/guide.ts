// The design guide agents read before they publish a page (the MCP `guide` tool).
// Plain Markdown, brand-neutral. A server can add its own house style with HOUSE_STYLE (docs/configuration.md).
// Written for openartifactd; some rules draw on ideas from Impeccable (https://github.com/pbakaus/impeccable,
// Apache-2.0), rewritten here rather than copied. See NOTICE.

import { MEMORY_GUIDE } from "./memory.ts";

export const GUIDE_TOPICS = ["pages", "design", "ui", "diagrams", "check", "slides", "memory"] as const;
/** Topics in the guide read whole (no topic). Slides are only for decks and memory isn't about pages, so an agent asks for them by name. */
const WHOLE: readonly GuideTopic[] = ["pages", "design", "ui", "diagrams", "check"];
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

/** Longest house style the guide carries, in characters. Longer text is cut, so one setting can't flood every agent. */
export const HOUSE_STYLE_LIMIT = 8_000;

const PAGES = `## Pages: when and how

Make a page when an answer would take more than about eight lines of prose, or has steps, parts that interact,
options to compare, a timeline, a before and after, or numbers. Plans, reviews, root causes, architecture,
trade-offs and change walkthroughs all qualify. Skip it for one-line answers, yes or no, and status pings.
For writing people will keep editing (specs, notes), make a doc with create_doc instead; for slides to present,
a deck with create_deck (guide topic slides).

1. **Pick the visual first** (see the design topic). Decide what the reader should see in the first screen.
   For a tool, dashboard or anything people click, read the ui topic too.
2. **Write one self-contained index.html** in a folder on disk: CSS, SVG and any script inline, no build step,
   no web fonts or CDN scripts unless the page needs them. Relative paths for any extra files.
3. **Lead with the answer.** A title that states the finding, then a TL;DR of one or two sentences, then the
   visuals, then short supporting notes. Diagrams over paragraphs; terse labels. Keep every fact, decision,
   owner and caveat the reader needs; cut only your own filler.
4. **Check the page before you publish** (see the check topic).
5. **Publish.** start_upload and curl when the page is on disk; publish_artifact with html or files when curl
   can't reach the server. Set title, project (the repo or product) and a few lowercase tags. Call list_tags
   first and reuse a tag that fits: one for the feature or ticket (managed-cloud, eng-144) and one for the kind
   of page (plan, design-options, walkthrough, research). Each tag has a page listing everything with it, so a
   new spelling of an existing tag splits that page. Fix tags later with update_artifact. To revise a page,
   find its id with list_artifacts and publish a new version with id and note: the link stays the same.
6. **Reply in two to four lines** that say what the page concludes, plus the link. Never a bare link, and
   don't paste the page's content back into the chat.

Never put secrets, tokens, keys or private personal data in a page: everyone who can sign in can read it.
Take numbers from the source (a query, a file, a command's output), not from memory, and say where they came from.
Where two sources disagree, say so in a line instead of picking one silently.`;

const DESIGN = `## Design

### Pick the visual by what you are explaining

| Content | Visual |
| --- | --- |
| A process, a request's path, a decision | Flowchart: boxes and arrows, one direction, decisions as diamonds or labelled forks |
| A system, its parts and what talks to what | Box-and-arrow architecture diagram, grouped by boundary (client, server, storage, third party) |
| Options or trade-offs | Side-by-side columns or a comparison table, with the recommended option marked |
| Things over time | Timeline, or swimlanes when several actors act |
| A bug or incident | Cause chain: symptom → mechanism → root cause → fix |
| A code change | Before and after panels with the changed lines highlighted |
| Numbers | A chart that fits the question (bars to compare, lines over time), with the value labelled; the finding is its title |
| A list of facts with the same fields | A table, not cards |

Show a comparison or a sequence as a visual instead of prose or a table, not as well: each fact once.
Every visual must carry information the prose doesn't; if it only decorates, cut it.

### The first screen

The reader judges the page in its first second. The first screen holds the title (stating the finding), the
TL;DR, and the one visual that sums the page up, filling a good part of the screen. A tool opens in a realistic
working state with the reader's data or clearly marked sample data, not an empty shell.

### Layout

- Text about 65 to 75 characters a line (max-width ~ 720px); diagrams, tables and bands may go wider (~ 1200px).
- Rhythm: tight spacing inside a group, generous between groups, more space above a heading than below it.
  Use one spacing scale (4px steps) instead of one-off values. Group by closeness before adding boxes.
- A long page gets one row of section links near the top. Number sections (1, 2, 3) only when their order
  matters, such as steps or phases; otherwise plain headings that state their point.
- Short paragraphs (three sentences at most). Bullets for parallel items. Bold for the one phrase that matters.
- It must read well at 400px wide (phone), beside a chat at about 700px, and at 1440px, with no sideways
  scroll of the whole page: \`box-sizing: border-box\`, \`min-width: 0\` on grid and flex children,
  \`minmax(0, 1fr)\` grid tracks, images \`max-width: 100%\`, and every wide table, code block or diagram in its
  own box with \`overflow-x: auto\`. A side gutter of at least 16px.
- End with what is still open or unverified, if anything, and the sources.

### Type

- System fonts are fine (\`--font\` below); a web font only when it adds something, always with a fallback.
- Title 32 to 48px with line height about 1.1; body 16 to 17px with line height 1.5 to 1.6; nothing below 13px.
  Clear steps between sizes and weights, headings in sentence case.
- \`font-variant-numeric: tabular-nums\` where numbers line up in columns.

### Colour

Use CSS variables so the whole page can be re-themed in one place. Unless this server's house style says
otherwise, use this neutral palette: one accent, greys for everything else, and status colours only for status.

\`\`\`css
:root {
  color-scheme: light dark;
  --bg: #ffffff; --surface: #f6f7f9; --border: #e2e5e9; --ink: #16181d; --muted: #5b6270;
  --accent: #2f5bd3; --accent-soft: #e8eefc; --good: #1d8348; --warn: #b26a00; --bad: #c0392b;
  --font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #121417; --surface: #1b1e23; --border: #2d3139; --ink: #eceef1; --muted: #9aa1ad;
          --accent: #7c9cf0; --accent-soft: #1f2a44; --good: #4cc38a; --warn: #f0b14a; --bad: #f2736a; }
}
body { background: var(--bg); color: var(--ink); }
\`\`\`

- Set the body background explicitly, and check the page in light and dark.
- Contrast: body text at least 4.5:1, large text 3:1. On a coloured surface, tint secondary text from that
  colour instead of using plain grey.
- Colour means something: the accent marks what matters most, status colours mark good, warning, bad.
  Never rely on colour alone: add a label.

### Avoid

These read as generated rather than designed. Use one only when the content truly calls for it.

- Grids of identical cards (icon, heading, text) as the page's structure; cards inside cards.
- The "hero metric" row: big numbers with small labels that repeat what the text says. A key figure is set
  large where it is discussed, with its source.
- Small all-caps or monospace labels above headings; monospace as decoration rather than for code and data.
- A coloured bar down one side of a box (left border, inset shadow). Use a full border or a tinted background.
- Gradient text, decorative gradients and blobs, glass and blur, glows, hard offset shadows.
- Emoji or Unicode symbols as icons or bullets; draw icons as simple SVG in one stroke weight, or leave them out.
- More than one accent colour; purple gradients; centred body text; a coloured word in the headline.
- Walls of text where a table or diagram would do; a diagram whose labels are full sentences.
- Placeholder content, lorem ipsum, invented numbers, testimonials or results, or claims you didn't check.`;

const UI = `## Tools, dashboards and interactive pages

For a page people use rather than read: a calculator, a planner, a dashboard, a form, a prototype.

- **Purpose first.** Name the one task the page is for; the controls for it lead, everything else supports it.
  Use patterns people already know (tabs, filters, a table with sorting) rather than inventing new ones.
- **Every state.** Design the empty, loading, error and filled states, plus hover, focus and disabled for
  controls. Error messages say what went wrong and how to fix it; buttons name their action ("Add row",
  not "Submit").
- **Controls.** Styled to match the page, at least 44px tall targets, 16px text in inputs (so phones don't
  zoom), a visible focus ring, and a stable id on each form control. Everything works with the keyboard, in
  the order it appears on screen. No modal when the task doesn't need one.
- **Data is text.** Values the page loads or the reader types go in with \`textContent\` (or are escaped:
  & < > " '), never pasted into HTML or SVG strings as markup.
- **Tables on phones.** Four short columns fit; wider tables either scroll in their own box or stack each row
  into label and value pairs under 600px.
- **Charts.** Simple bars and timelines can be HTML rows with a percentage width. Draw an SVG chart at its
  container's width and redraw it on resize (ResizeObserver); put each label in clear space.
- **Motion.** One purposeful transition at most, short and eased out; none under
  \`prefers-reduced-motion: reduce\`. Never animate blurred or blended layers: it stalls phones.
- **Scripts.** One script error blanks the page: put the script last, declare before use, and keep fixed text
  in the HTML rather than building it in JavaScript. Keep the code small: data in arrays, rendered with map.
- **Storage.** A page may run sealed, where localStorage lasts only while it's open: don't rely on it to keep
  someone's work.`;

const DIAGRAMS = `## Diagrams

Draw diagrams as inline SVG (or HTML boxes laid out with CSS grid or flex and arrows between them). No
image of a diagram, no diagram library from a CDN unless the page already needs one.

- Give every SVG a viewBox and width: 100%, so it scales; set font-family and font-size on the svg so text
  matches the page. Labels 13 to 15px; never smaller than 12px at the page's normal width. A diagram wider
  than a phone sits in its own box with \`overflow-x: auto\` and a sensible min-width, or gets a stacked layout.
- Lay nodes on a grid: equal widths per row, equal gaps (e.g. 40px), one main direction (left to right or top
  to bottom). Line up centres so arrows run straight.
- Arrows: one <marker> arrowhead defined in <defs>, stroke 1.5 to 2px, using the muted or ink colour. Label an
  arrow only when its meaning isn't obvious, with two to four words placed beside the line, not on top of it.
- Nodes: rounded rectangles (rx 8), a short bold name and at most one line of detail. Fill with --surface and
  a --border stroke; the one node the reader should look at uses --accent-soft and an --accent stroke.
- Group parts that belong together (a service, a trust boundary) in a dashed, labelled container.
- Size each box for its text: estimate about 8px per character at 14px, plus padding, or let text wrap
  with <foreignObject> or HTML boxes. Overlapping or clipped labels are the most common defect: check them.
- Label things in place rather than in a legend where you can; add a legend only when colours or line styles
  carry meaning that labels can't.
- Add a one-line caption under each diagram saying what to notice.
- Use currentColor or the CSS variables in fill and stroke so the diagram follows dark mode.`;

const CHECK = `## Check the page before you publish

Look at the page yourself before anyone else does. The published link may sit behind a sign-in that your
browser can't pass, so check the local file. Look once, fix everything that look shows, then look once more.

1. Open the local index.html in a browser (file://, or a static server such as \`python3 -m http.server\`).
   Headless works: Playwright or Chromium can load it and save screenshots.
2. Screenshot it full page at about 1280px and 390px wide, in light and dark (\`colorScheme\` in Playwright),
   and look at the screenshots.
3. Fix what you see: overlapping or clipped labels, text running out of boxes, arrows pointing at nothing,
   anything wider than the phone screen, low contrast, empty sections, a first screen with no clear point.
4. For a tool, click through it: each control works, and the empty and error states look right.
5. Read the browser console: fix every error.
6. Check that numbers, names, dates and links on the page match the source.

If no browser is available where you run, say so in your reply ("not checked in a browser") rather than
implying the page was checked.`;

const SLIDES = `## Slides: decks people present

Make a deck when the person will stand up and present, or asks for slides; use a page for something read alone,
and a doc for writing people keep editing. A deck gets Present (full screen, arrow keys, clickers, swipe), a
presenter window with speaker notes, the next slide and a timer, a slide grid, phone reading and a PDF, without
you asking. ${"`"}create_deck${"`"} makes one; ${"`"}read_deck${"`"} and ${"`"}edit_deck${"`"} change it slide by slide.

**Write only the slides.** Each slide is one ${"`"}<section>${"`"}, 1920 by 1080 px. The theme, footers (deck title and
slide number), the scaling to any screen, bar charts, the overflow check and the print CSS are added when the deck
is shown, so the file stays small:

${"```"}html
<section data-layout="statement">
  <div class="big">28</div>
  <p>pull requests merged in the week of Dec 7 to 13.</p>
  <p class="src">Source: git log of main</p>
  <aside class="notes">What to say on this slide, for the presenter window.</aside>
</section>
${"```"}

**Pick a layout per slide** with data-layout. Built-in layouts keep slides consistent, and they keep the deck
ready for PowerPoint export later (laid out text, lists, tables and charts become editable there; free designs
become pictures):

| data-layout | For | What goes inside |
| --- | --- | --- |
| title | Opening slide | h1, p.sub, p.by |
| section | Break between parts | h2, p |
| statement | One number or one sentence | div.big, p, p.src |
| bullets | A short list | h2, ul (3 to 5 items) |
| two-col | Compare two things | h2, div.cols with two divs (each h3 and ul or p) |
| chart | Bars from data | h2, figure data-chart="bar" holding table.data (rows of th label, td value), figcaption |
| figure | A diagram or picture | h2, div.art with an inline SVG or img |
| table | Rows of facts | h2, table.grid with thead and tbody |
| timeline | Steps or phases | h2, ol.steps of li each starting with a b title (3 to 5 steps) |
| closing | The ask or next step | h2, p, span.pill |

A slide with no layout is free: design it as you like inside the 1920 by 1080 section. Use that only when no
layout fits.

**Sizes.** Text is set for a room: titles 124px, headings 76px, body 40px, nothing under 26px. One idea per slide,
a heading that states it, at most about 40 words of body text. Long content goes in the notes or in more slides,
not in smaller text. The grid marks a slide whose content runs past the bottom: fix it by cutting text.

**Speaker notes** go in ${"`"}<aside class="notes">${"`"}, as plain text: what to say, the source of a number, the
detail that didn't fit. They show in the presenter window and under each slide on a phone, never on the slide.

**Look.** Two themes: paper (light, the default) and ink (dark), chosen with theme. Change colours and fonts
in the deck's css with the theme's variables, not by restyling every slide: --d-accent, --d-accent-ink,
--d-soft, --d-bg, --d-ink, --d-muted, --d-line, --d-surface, --d-font. If the house style below names
colours or a font, set them there. Keep images and fonts inside the deck: no remote URLs.

**Check before you share.** read_deck lists every slide's title: read them in order, they should tell the story
on their own. Count the words on each slide. If you can open the link in a browser, look at the slide grid for
overflow marks and at a phone width.

**Edit, don't republish.** To change a deck, read_deck, then edit_deck with the slide ids and each slide's hash
as if_hash. Ids stay with their slides across versions, so links to a slide (?slide=3 counts from 1) and later
comments stay put. If a slide changed since you read it, nothing is changed and you get the slide as it is now.

**People edit too, and comment.** People change text, notes and the order of slides in the browser, so read the
deck again before each edit. Their comments are pinned to slides: read_deck lists the open ones, and
reply_comment, resolve_comment and add_comment (with slide) work on decks as on docs. Close the tags you open:
people click a heading, paragraph or list item to type in it, and an unclosed <p> or <li> stops that working.`;

const SECTIONS: Record<GuideTopic, string> = { pages: PAGES, design: DESIGN, ui: UI, diagrams: DIAGRAMS, check: CHECK, slides: SLIDES, memory: MEMORY_GUIDE };

function houseStyleSection(site: string, houseStyle: string | null): string {
  if (!houseStyle) {
    return `## House style\n\n${site} has no house style: use the neutral palette above and no logo or brand name.`;
  }
  return (
    `## House style for ${site}\n\n` +
    "Pages on this server follow this house style. Where it differs from the guide above (colours, fonts, " +
    "layout, tone), the house style wins: set its colours in the CSS variables rather than hard-coding them.\n\n" +
    houseStyle
  );
}

/** The guide as Markdown: one topic, or the whole guide when topic is undefined. */
export function guideText(site: string, houseStyle: string | null, topic?: GuideTopic): string {
  const intro =
    `# How to make a good page on ${site}\n\n` +
    "Read this before your first publish in a session, then follow it. " +
    `Topics: ${GUIDE_TOPICS.join(", ")}; call guide with a topic to read only that part. ` +
    'For a deck (slides to present), read topic "slides"; for project memory, topic "memory". Neither is part of this whole guide.';
  if (topic) {
    const parts = [SECTIONS[topic]];
    if (topic === "design" || topic === "slides") parts.push(houseStyleSection(site, houseStyle));
    return parts.join("\n\n");
  }
  return [intro, ...WHOLE.map((t) => SECTIONS[t]), houseStyleSection(site, houseStyle)].join("\n\n");
}

/** HOUSE_STYLE (text), else HOUSE_STYLE_FILE (a Markdown file). Empty or unset: null. */
export function loadHouseStyle(env: Record<string, string | undefined>, read: (path: string) => string): string | null {
  let text = env.HOUSE_STYLE?.trim();
  const file = env.HOUSE_STYLE_FILE?.trim();
  if (!text && file) {
    try {
      text = read(file).trim();
    } catch (e) {
      throw new Error(`HOUSE_STYLE_FILE: can't read ${file} (${(e as Error).message})`);
    }
  }
  if (!text) return null;
  // Lets a one-line .env value hold paragraphs and lists.
  text = text.replace(/\\n/g, "\n");
  return text.length > HOUSE_STYLE_LIMIT ? `${text.slice(0, HOUSE_STYLE_LIMIT)}\n\n(House style cut at ${HOUSE_STYLE_LIMIT} characters.)` : text;
}
