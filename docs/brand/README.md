# Logo

A lowercase a and a terminal's block cursor: the cursor waits for the next thing an agent writes.

| File | Use |
| --- | --- |
| `logo.svg`, `logo-dark.svg` | Mark and name, on light and dark grounds |
| `mark.svg`, `mark-dark.svg` | The mark alone |
| `icon.svg` | The mark on its pine tile: favicons |
| `icon-square.svg`, `icon-512.png` | Square tile for phone and store icons, which round their own corners |

- Colours: the a takes the text colour (`#101a16` on light, `#e6eeea` on dark, white on pine). The cursor is teal: `#0b5d55` on light, `#2aa898` on dark and pine. The tile is pine `#0f2622`.
- The name is set in IBM Plex Mono Medium, lowercase. In these files it is outlined, so they need no font. IBM Plex is under the SIL Open Font License.
- Where the page can animate, the cursor may blink like a terminal cursor (`steps(1)`, every 1.1 s, never with reduced motion). The website header and the sign-in pages do; the app sidebar stays still.
- The app draws the mark in `src/web/components/shell.tsx` (`Logo`); the website in `site/index.html`.

## Share image

`site/img/og.png` (1200×630) is the picture X, LinkedIn, Slack and others show when someone pastes a link to openartifactd.dev. Its source is `share-card.html`, which uses the website's fonts and hero images. To redraw it, open that file in a 1200×630 browser window at 2× and screenshot it, then scale the capture down to 1200×630. The Pages deploy adds `?v=<hash>` to the image URL, so a new image shows the next time the link is pasted.
