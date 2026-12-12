// The design guide agents read before they publish a page (the MCP `guide` tool).
// Plain Markdown, brand-neutral. A server can add its own house style with HOUSE_STYLE (docs/configuration.md).

export const GUIDE_TOPICS = ["pages", "design", "diagrams", "check"] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

/** Longest house style the guide carries, in characters. Longer text is cut, so one setting can't flood every agent. */
export const HOUSE_STYLE_LIMIT = 8_000;

const PAGES = `## Pages: when and how

Make a page when an answer would take more than about eight lines of prose, or has steps, parts that interact,
options to compare, a timeline, a before and after, or numbers. Plans, reviews, root causes, architecture,
trade-offs and change walkthroughs all qualify. Skip it for one-line answers, yes or no, and status pings.
For writing people will keep editing (specs, notes), make a doc with create_doc instead.

1. **Pick the visual first** (see the design topic). Decide what the reader should see in the first screen.
2. **Write one self-contained index.html** in a folder on disk: CSS, SVG and any script inline, no build step,
   no web fonts or CDN scripts unless the page needs them. Relative paths for any extra files.
3. **Lead with the answer.** A title, then a TL;DR of one or two sentences that states the conclusion, then
   the visuals, then short supporting notes. Diagrams over paragraphs; terse labels.
4. **Check the page before you publish** (see the check topic).
5. **Publish.** start_upload and curl when the page is on disk; publish_artifact with html or files when curl
   can't reach the server. Set title, project (the repo or product) and a few lowercase tags. To revise a page,
   find its id with list_artifacts and publish a new version with id and note: the link stays the same.
6. **Reply in two to four lines** that say what the page concludes, plus the link. Never a bare link, and
   don't paste the page's content back into the chat.

Never put secrets, tokens, keys or private personal data in a page: everyone who can sign in can read it.
Take numbers from the source (a query, a file, a command's output), not from memory, and say where they came from.`;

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
| Numbers | A chart that fits the question (bars to compare, lines over time), with the value labelled |
| A list of facts with the same fields | A table, not cards |

Prefer one strong visual per section to several weak ones. Every visual must carry information the prose
doesn't; if it only decorates, cut it.

### Layout

- Title, then the TL;DR in a highlighted box, then sections numbered 01, 02, … with short headings.
- Pages with more than four sections get a contents list near the top (sticky on wide screens is nice).
- Text column about 70 characters wide (max-width ~ 720px); diagrams and tables may go wider (~ 1100px).
- Generous whitespace: 24 to 48px between sections. Body text 16 to 17px, line height 1.5 to 1.6.
- Works from 390px (phone) to 1440px wide: wide tables scroll inside their own box, SVGs scale with viewBox.
- Short paragraphs (three sentences at most). Bullets for parallel items. Bold for the one phrase that matters.
- End with what is still open or unverified, if anything, and the sources.

### Colour and type

Use CSS variables so the whole page can be re-themed in one place. Unless this server's house style says
otherwise, use this neutral palette: one accent, greys for everything else, and status colours only for status.

\`\`\`css
:root {
  --bg: #ffffff; --surface: #f6f7f9; --border: #e2e5e9; --ink: #16181d; --muted: #5b6270;
  --accent: #2f5bd3; --accent-soft: #e8eefc; --good: #1d8348; --warn: #b26a00; --bad: #c0392b;
  --font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #121417; --surface: #1b1e23; --border: #2d3139; --ink: #eceef1; --muted: #9aa1ad;
          --accent: #7c9cf0; --accent-soft: #1f2a44; --good: #4cc38a; --warn: #f0b14a; --bad: #f2736a; }
}
\`\`\`

- Text on backgrounds must reach 4.5:1 contrast; check light and dark.
- Colour means something: the accent marks what matters most, status colours mark good, warning, bad.
  Never rely on colour alone: add a label or an icon.

### Avoid

- Filler: stat cards with no source, "key insights" cards that repeat the text, decorative gradients and blobs.
- Emoji as bullets or headings, more than one accent colour, cards inside cards, centred body text.
- Walls of text where a table or diagram would do; a diagram whose labels are full sentences.
- Placeholder content, lorem ipsum, invented numbers, or claims you didn't check.`;

const DIAGRAMS = `## Diagrams

Draw diagrams as inline SVG (or HTML boxes laid out with CSS grid or flex and arrows between them). No
image of a diagram, no diagram library from a CDN unless the page already needs one.

- Give every SVG a viewBox and width: 100%, so it scales; set font-family and font-size on the svg so text
  matches the page. Labels 13 to 15px; never smaller than 12px at the page's normal width.
- Lay nodes on a grid: equal widths per row, equal gaps (e.g. 40px), one main direction (left to right or top
  to bottom). Line up centres so arrows run straight.
- Arrows: one <marker> arrowhead defined in <defs>, stroke 1.5 to 2px, using the muted or ink colour. Label an
  arrow only when its meaning isn't obvious, with two to four words placed beside the line, not on top of it.
- Nodes: rounded rectangles (rx 8), a short bold name and at most one line of detail. Fill with --surface and
  a --border stroke; the one node the reader should look at uses --accent-soft and an --accent stroke.
- Group parts that belong together (a service, a trust boundary) in a dashed, labelled container.
- Size each box for its text: estimate about 8px per character at 14px, plus padding, or let text wrap
  with <foreignObject> or HTML boxes. Overlapping or clipped labels are the most common defect: check them.
- Add a one-line caption under each diagram saying what to notice. Add a legend only when colours or line
  styles carry meaning.
- Use currentColor or the CSS variables in fill and stroke so the diagram follows dark mode.`;

const CHECK = `## Check the page before you publish

Look at the page yourself before anyone else does. The published link may sit behind a sign-in that your
browser can't pass, so check the local file.

1. Open the local index.html in a browser (file://, or a static server such as \`python3 -m http.server\`).
   Headless works: Playwright or Chromium can load it and save screenshots.
2. Screenshot it at about 1280px and 390px wide, full page, and look at the screenshots.
3. Fix what you see: overlapping or clipped labels, text running out of boxes, arrows pointing at nothing,
   tables wider than the screen without their own scroll, unreadable contrast, empty sections.
4. Read the browser console: fix every error.
5. Check that numbers, names and links on the page match the source.

If no browser is available where you run, say so in your reply ("not checked in a browser") rather than
implying the page was checked.`;

const SECTIONS: Record<GuideTopic, string> = { pages: PAGES, design: DESIGN, diagrams: DIAGRAMS, check: CHECK };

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
    `Topics: ${GUIDE_TOPICS.join(", ")}; call guide with a topic to read only that part.`;
  if (topic) {
    const parts = [SECTIONS[topic]];
    if (topic === "design") parts.push(houseStyleSection(site, houseStyle));
    return parts.join("\n\n");
  }
  return [intro, ...GUIDE_TOPICS.map((t) => SECTIONS[t]), houseStyleSection(site, houseStyle)].join("\n\n");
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
