# Design

The site's design system. The source of truth is the code: tokens in `apps/web/app/globals.css`, the kit in
`apps/web/components/ui.tsx`. This file says what they are for; when the two disagree, fix whichever is wrong in the
same change.

## The mark and the accent

The brand has no picture and one accent, `--brand` (lavender `#b4a1ff` on dark, violet `#7a66f5` on light): the
active segment, a live state, a hovered tile's lower edge, the current launch step. Market colours (`--up`,
`--down`) stay where money moves. Figures stand open, with no rule; nothing glows, and nothing moves for its own sake:
the one thing that travels is a token tile changing places when trades change its rank.

## Tokens

Every colour is a CSS variable on `:root` (light) and `.dark`, exposed to Tailwind through `@theme inline`
(`bg-surface`, `text-body`, `border-line`, `text-brand` …). Pages never write a hex value.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#fafafa` | `#000000` | Page background |
| `--surface` | `#ffffff` | `#0a0a0a` | Cards, menus, dialogs |
| `--surface-2` | `#f5f5f5` | `#1a1a1a` | Inset areas, hover fills, muted controls |
| `--line` | `#ebebeb` | `#242424` | Dividers, card rings, borders |
| `--line-strong` | `#d4d4d4` | `#3d3d3d` | Input borders |
| `--ink` | `#171717` | `#ededed` | Headings, body text, the primary button fill |
| `--body` | `#4d4d4d` | `#a1a1a1` | Secondary text, labels |
| `--mute` | `#8f8f8f` | `#7c7c7c` | Fine print, placeholders, mono facts |
| `--inverse` | `#ffffff` | `#0a0a0a` | Text on an ink fill |
| `--brand` | `#7a66f5` | `#b4a1ff` | The one accent; also the focus ring |
| `--up` / `--down` | `#1a7f37` / `#cf222e` | `#3fb950` / `#f85149` | Price moves, buys and sells, gains and losses |
| `--warn` | `#a35200` | `#f5a623` | Caution states |
| `--series-1…4` | `#2a78d6` `#eb6834` `#1baf7a` `#eda100` | `#3987e5` `#d95926` `#199e70` `#c98500` | Chart categories, in this fixed order (adjacent pairs checked for colour-vision safety on the surface) |

coss ui's semantic tokens are mapped onto these in `globals.css` (`--color-primary` = ink, `--color-muted` =
surface-2, `--color-border` = line, `--color-input` = line-strong, `--color-ring` = brand, `--color-destructive` =
down, success/warning/info = up/warn/series-1), so its components need no restyling.

The theme is a `.dark` class on `<html>`, switched with a short crossfade (View Transitions, or a colour transition
where the API is missing); `prefers-reduced-motion` turns the crossfade off.

## Type

- Geist only (`geist/font`, sans and mono). No serif, no third face, no canvas-drawn text.
- `.display`: weight 600, tracking `-0.04em`, for page titles and headline figures. Page titles are 36 px on
  mobile, 44 px from `sm` (`PageHeader`); a `Stat` figure is 26 px.
- Body 15/16 px; labels and captions 12 px. Weight 600 is the ceiling.
- Numbers in Geist Mono with tabular figures (`.num`): prices, amounts, addresses, the mono fact line on a tile.
- `.eyebrow` (12 px mono, uppercase, mute) is for inner pages only (launch, roadmap, admin); the home page has none.
- Sentence case everywhere; nothing is set in capitals except the eyebrow.

## Surfaces and shape

- A card is `bg-surface` with the hairline ring (`shadow-card`: a 1 px ring plus two faint offsets on light, the ring
  alone on dark), radius 8. No drop shadows, no glows, no beams.
- `shadow-float` is only for things that sit above the page: menus, popovers, dialogs, the consent and feedback
  panels, chart tooltips.
- Radius: 8 px for cards and surfaces (`--radius`), 6 px for buttons and inputs (`rounded-md`), full for badges.

## The kit

Controls come from coss ui (coss.com/ui, Base UI + Tailwind v4, MIT), installed as source under
`apps/web/components/ui/*` through the shadcn CLI (`components.json` maps the `@coss` registry). Pages never import
those files directly: `components/ui.tsx` is the kit, a thin layer that gives every primitive the house palette and
the site's few shapes:

- `Button` and `LinkButton`: primary (ink fill), secondary (outline), ghost; `loading` keeps the width.
- `Tabs` (underline on the brand colour) for sections, `Segmented` for small in-card toggles, `Switch` for on/off.
- `Dial`: a percentage you turn (taxes and shares on the launch form), with its label and a one-line caption under
  it. `limit` caps it below its scale when other shares take the rest. Lists of amounts keep plain inputs.
- `Select`, `Input`, `AmountInput`, `Textarea`, `Field`.
- `Badge` (default, solid, warn, up), `Table`/`Td`, `Empty`, `Skeleton`, `Meter`, `Row`, `InfoLine`, `Pager`
  (page numbers under a list).
- `Card` (ours, not coss): the box, with an optional header row.
- `PageHeader`: optional eyebrow, the title, one sentence, an optional slot on the right.
- `Stat`/`StatStrip`: number first, label under it, open, no rule.

Dialogs, menus, popovers, tooltips and checkboxes are coss primitives used directly where needed (consent, feedback,
the wallet menu, the owner console).

## One of each

- One token card: `components/TokenTile.tsx` (logo filling a square, name with badges, market cap as the headline
  figure with the day's change, one mono line of facts, the day's line) is the only card a token gets, in every
  grid. Tables (`Table`/`Td`) are the only other way to list tokens.
- One figure: `Stat`/`StatStrip`, on home, token, profile and analytics.
- One chip: `Badge`.

## Page flow

A page opens with its title and one sentence, then the work. Home: the promise over the slideshow → four figures →
the market (Trending is its first tab). Every tab is the same grid of tiles, in rows, with numbered pages under it
(`Pager`, 20 tiles a page); nothing scrolls sideways. The platform token holds the first place of every page of
every sorted tab, fixed; the tiles after it trade places with a short spring as trades change their order, and a
tile that just traded bumps once. The watchlist is the visitor's own list and has no fixed first tile. No eyebrows, no network pills, no secondary links in the hero, no ticker
above the fold.

## Data pages

Analytics is a bento (`components/analytics/`): one 12-column grid of tiles, pure SVG charts with scrub and tooltips,
count-ups, ranked lists; no chart library. Series take `--series-1…4` in order; money moves take `--up`/`--down`.
The same tile is the pattern for any future data page.

## Effects

From React Bits (MIT + Commons Clause, sources under `apps/web/components/fx/`, added with the shadcn CLI from the
`@react-bits` registry in `components.json` and then ported to TypeScript files there; used inside the product only): the
home headline (Tech Text), the home background (Morph Slider, full bleed behind a scrim, `components/Hero.tsx`), the
launch opening (Flux Lines, `components/FxHeader.tsx`), every segmented control and section tab (Rubber Segment,
behind the kit's `Segmented` and `Tabs`), every on/off (Squish Switch, behind the kit's `Switch`: theme, consent,
feedback, admin) and the percentage dials of the launch form (Comet Dial, behind the kit's `Dial`, in `--brand` on
`--ink`, figures in Geist Mono). Nothing else comes from an effects library. Paid catalogues (React Bits Pro) are not used.

## Don't

- Don't add a second accent. Lavender/violet is the only colour that is not about money or a chart series.
- Don't write hex values in components; add or reuse a token.
- Don't give a card a drop shadow, a glow or a gradient border.
- Don't make a second kind of token card, figure or chip.
- Don't put more than one decision in a group on a form: a title, one line, the control. Rarely changed settings go
  under "More options".
- Don't import `components/ui/*` from a page; go through `components/ui.tsx`.
- Don't add a font, a serif or a weight above 600.
- Don't model the look on another product's design system; the system is the one described here.
