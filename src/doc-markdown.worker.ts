// Markdown to blocks and back, in a worker. BlockNote needs a DOM (jsdom) for these, and it puts `window` and
// `document` on globalThis; in the main thread that would make the UI's server rendering think it runs in a browser.
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { getDocument } from "@blocknote/server-util/dom";

declare const self: Worker;

const editor = ServerBlockNoteEditor.create({}, getDocument());

self.onmessage = async (ev: MessageEvent<{ id: number; op: "parse" | "render"; input: unknown }>) => {
  const { id, op, input } = ev.data;
  try {
    const result =
      op === "parse" ? await editor.tryParseMarkdownToBlocks(input as string) : (await editor.blocksToMarkdownLossy(input as never)).trim();
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: String((e as Error)?.message ?? e) });
  }
};
