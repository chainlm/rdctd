# Rdctd identity

Rdctd is pronounced "redacted". The whole identity is one mark: a solid rounded bar that stands where a value would be, the way the site draws a private balance. Everything else is the site's own register: Geist, black and white, plain surfaces, and nothing added.

## Files

| File | What it is |
|---|---|
| `logo-light.svg` | Bar + wordmark, `#0a0a0a` ink, for light backgrounds. Transparent. |
| `logo-dark.svg` | Bar + wordmark, `#f5f5f5` ink, for dark backgrounds. Transparent. |
| `mark-light.svg` / `mark-dark.svg` | The bar alone, same inks. Transparent. |
| `x-avatar-a.svg` / `x-avatar-b.svg` / `x-avatar-c.svg` | X profile picture options, 400 × 400. **C is the one in use** (chosen by the owner, 2026-12-02). |
| `x-header-a.svg` / `x-header-b.svg` | X header options, 1500 × 500. **B is recommended.** |
| `x-avatar-a-light.svg` / `x-avatar-b-light.svg` / `x-avatar-c-light.svg` | The same avatars in the site's light theme: `#0a0a0a` on `#ffffff`. |
| `x-header-a-light.svg` / `x-header-b-light.svg` | The same two headers in the light theme: `#0a0a0a` type and bar on `#ffffff`, secondary word in `#6a6a6a`. |
| `png/` | All avatar and header files rasterised at exactly 400 × 400 and 1500 × 500, opaque RGB. Upload these to X. Also `logo-dark.png` / `logo-light.png`: the logo on its background, 1200 × 400. |
| `x-profile.md` | Display name, handles, bios, links and the first posts. |

"Light" and "dark" name the background the file is made for (the same as the site's light and dark themes).

## X profile: which files and why

- **Avatar C** (the whole logo: bar and wordmark, 248 px wide on 400, inside the circle X crops to) is the one in use. It carries the name, so the bar cannot be read as a minus or a no-entry sign. Seen round at 48, 96 and 200 px: clear from 96 px up; at 48 px the bar is clear and the wordmark small but readable.
- **Avatar A** (the logo's own bar, 2.5 : 1, centred, 220 px wide on 400) was the first recommendation: it is the mark, so the avatar, the logo and the site header are one sign. It is still a clear bar at 24 px. **Avatar B** uses the longer bar the site draws over hidden figures (5 ch of Geist Mono). It ties to the product rather than the logo, but at small sizes it reads even more like a minus sign. Both share one weakness: a horizontal bar centred in a circle can read as "minus" or "no entry". The logo context (name and handle beside it) carries it; that is why the bar stays plain and not red.
- **Header B** (`0x3b9e…41a7 holds` followed by a bar) is recommended: it shows the whole idea without a claim. The address stays readable and only the holding is barred, which is exactly what the product does. **Header A** says it in words ("Hide what you hold, not who you are."); use it if B feels too cryptic to people new to the account.
- **Dark or light:** dark is recommended. Each version loses its circle edge in the X theme that matches its background (seen in the renders: the light avatar's disc disappears on X's white UI, the dark one nearly does on "Lights out"). That is a wash, so the tie-break is how each behaves in the other theme: the dark avatar is a crisp black disc on white feeds, while the white avatar is the brightest object on a dark feed and reads louder than the rest of the identity. Dark also matches the site's dark theme, which is where most screenshots of the product will come from. Use the light set if the account's other imagery (screenshots, post images) is mostly light.
- All content in both headers sits inside 290–1210 px horizontally and about 225–285 px vertically: clear of the avatar overlap at the lower left (about 30–380 px on desktop) and of the top and bottom 60 px that mobile crops.

## Logo

**Construction.** Measured from `apps/web/components/shell/wordmark.tsx`, with *b* = the bar's height (8 px when the wordmark is at its site size of 17 px):

- Bar: 2.5*b* wide, 1*b* tall, corner radius 0.25*b*. Solid, the colour of the text.
- Gap between bar and wordmark: 1*b*.
- Wordmark: `rdctd`, lowercase, Geist SemiBold (600), letter spacing −0.03 em, font size 2.125*b*.
- Vertical position: the bar is centred on the line box, which in Geist sits 0.355 em above the baseline. So the bar rides slightly above the middle of the x-height. That is how the site renders it; keep it.

In the SVG files the font size is 68 units, so the bar is 80 × 32 with radius 8, the gap is 32, and the artwork is 273.57 × 49.1.

**Text is outlined.** The wordmark and all header type are converted to paths from the Geist variable font the site already ships (instanced at the stated weight, with the font's own kerning and the site's letter spacing). A `font-family="Geist"` reference would fall back to Helvetica or Arial wherever Geist is not installed, which includes X's upload pipeline, most image tools and the rasteriser used for `png/`. Outlines render the same everywhere. To set new type, use Geist itself; do not trace from these files.

**Clear space.** At least 1*b* (one bar height) on every side, free of other type and edges. For the mark alone, also 1*b*.

**Minimum size.** Logo: 68 px wide on screen (its size in the site header), 18 mm in print. Mark: 20 px wide (the site's own bar). Below that, use nothing rather than a smaller logo.

**Do**
- Use `logo-light` on white or very light grey, `logo-dark` on `#0a0a0a` or black.
- Scale the whole lockup uniformly.
- Use the mark alone where the name is already present and space is tight (a favicon, beside the handle). The X avatar uses the whole logo.

**Don't**
- Recolour it. No accent colour, no gradient, no outline, no shadow, no glow.
- Change the bar's proportion, round it into a pill, or square its corners.
- Animate it as a glitch, scramble, or "decrypting" effect in brand assets. (The site's reveal animation belongs to the product, on real values.)
- Capitalise the wordmark (`Rdctd` is the name in sentences; `rdctd` is how the logo is set).
- Put it on a photo, a pattern or a mid-grey where either ink drops below 4.5 : 1.
- Pair it with locks, eyes, shields, masks, stamps, "classified" props or crypto symbols.

## Colour

Black, white and the site's neutral greys. Every value is the site's OKLCH token converted to sRGB.

| Role | Hex | Token in `globals.css` |
|---|---|---|
| Ink on light / background on dark | `#0a0a0a` | light `--chatcn-fg`, dark `--chatcn-bg` (oklch 0.145 0 0) |
| Background on light | `#ffffff` | light `--chatcn-bg` (oklch 1 0 0) |
| Ink on dark | `#f5f5f5` | dark `--chatcn-fg` (oklch 0.97 0 0) |
| Secondary text on light | `#6a6a6a` | light `--chatcn-fg-subtle` (oklch 0.525 0 0) |
| Secondary text on dark | `#868686` | dark `--chatcn-fg-subtle` (oklch 0.62 0 0) |
| Hairline on light | `#e1e1e1` | light `--chatcn-border` (oklch 0.91 0 0) |
| Hairline on dark | `#2a2a2a` | dark `--chatcn-border` (oklch 0.285 0 0) |

Contrast: `#f5f5f5` on `#0a0a0a` is 18.2 : 1; `#0a0a0a` on white 19.8 : 1; both secondary greys are 5.4 : 1 on their background.

No third colour. The site's green and red mean price up and price down and stay inside the product; they never appear in brand assets or posts.

## Typography

One family, Geist, in two cuts: Geist for words, Geist Mono for figures and addresses (the site's `rd-num`).

| Use | Face | Weight | Size (at 1500 px wide) | Letter spacing |
|---|---|---|---|---|
| Logo wordmark | Geist | 600 | from the logo file only | −0.03 em |
| Header / image headline | Geist | 600 | 56 px | −0.025 em (the site's `tracking-tight`) |
| Addresses, figures | Geist Mono | 500 | 48 px | −0.02 em |
| Secondary words in an image | Geist Mono or Geist, in the secondary grey | 500 | same as the line they sit in | as above |
| Body text in images (rare) | Geist | 400 | 32 px minimum | 0 |

Sentence case everywhere. One line of type per image, two at most for a post image. No italics, no all-caps labels.

## The bar as a device

The bar is the site's `rd-bar`: height 0.82 em, bottom 0.08 em below the baseline, radius 0.14 em, width counted in characters (`ch`) of the text it replaces, the colour of that text. In posts and images it means exactly one thing: **a value that exists and is not yours to read.**

**May be redacted**
- A balance or holding ("0x3b9e…41a7 holds ▬").
- The amount of a private transfer.
- A private balance's size in a mock of the product, where the real product would show the bar too.

**May not be redacted**
- Addresses, buy and sell amounts, prices, the tax, the amounts moved into or out of a private balance. They are public on Rdctd, and drawing a bar over them would claim a privacy the product does not give.
- Any word that a sentence's meaning depends on. If a reader could fill the blank in two ways, rewrite it.
- Risks, terms, fees or disclaimers. Never as a joke.
- Other people's or real wallets' data. Use made-up, truncated addresses.

**How to use it**
- One bar per image. It is the punchline, not a texture.
- Set it at the width of the value it hides (a 9-digit balance gets roughly 9 ch), in the same ink as the text around it.
- Never as a decorative stripe, a divider, a loading bar or a pattern.

## Voice and tone

Plain, exact, a little dry. Short sentences. We say what the product does and stop. The audience reads contracts and knows when they are being sold to; the respect is in being precise about the limits.

Example lines:

1. Hide what you hold, not who you are.
2. Your address is public. Your balance doesn't have to be.
3. Wallet trackers can see that you bought. They can’t read your private balance.
4. Every token is born in its final pool. The liquidity is locked for good, including from the creator.
5. A private buy is one transaction. The tokens never show in your wallet.
6. Privacy here is narrow and exact: balances, and the amounts of private transfers. Nothing else.
7. Live on Base Sepolia testnet. Break it, then tell us.
8. Sending between private balances is what breaks the link. Moving in and out is public.

**Words and claims to avoid**

- *anonymous, anonymity, untraceable, invisible, stealth, incognito, dark pool, ghost* — the address and every trade are public.
- *private trading, private swaps, hidden trades, hidden buys* — buy and sell amounts are public.
- *nobody can ever know what you hold* — watching public moves in and out can often estimate it; say that instead.
- *zero-knowledge, ZK, military-grade, unbreakable, quantum-proof* — the privacy is Inco's confidential token, which has operators and depends on their network.
- *audited, secure, safe, rug-proof, risk-free* — there is no external audit; locked liquidity does not stop a creator selling their own first buy.
- *moon, 100x, gem, alpha, early, don't miss, guaranteed, passive income, yield* — no price, profit or return language, no investment advice.
- *mainnet soon, launching on mainnet, our token, airdrop, points* — none are announced.
- *redact* / *reveal* as jargon without explanation; say "make private" and "make public", as the site does.

Ban emoji in assets and keep them out of posts. No hashtag walls.
