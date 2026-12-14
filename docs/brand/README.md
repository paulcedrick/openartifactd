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
- Where the page can animate, the cursor may blink a few times and then stay (`steps(1)`, 1.1 s, 4 times, never with reduced motion).
- The app draws the mark in `src/web/components/shell.tsx` (`Logo`); the website in `site/index.html`.
