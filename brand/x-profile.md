# Rdctd on X: account copy

English only. Every line here was checked against what the product actually hides: **balances, and the amounts of private transfers**. Addresses, buys and sells, and the amounts moved into or out of a private balance are public. Character counts are X's own (a link counts as 23).

## Profile

**Display name:** `Rdctd`

Keep it to the name. The bio carries the description; a display name like "Rdctd | Private launchpad" overclaims and reads as spam in replies.

**Handle candidates** (availability not checked, by instruction; check on X before deciding):

1. `@rdctd` (shortest; matches the name exactly)
2. `@rdctdfun` (matches the domain)
3. `@rdctd_fun` (fallback if the other two are taken)

**Bio** (limit 160). In use, short:

> Token launchpad on Base. Hide what you hold, not who you are. Testnet live.

*75 characters. What it is, the one idea, where it stands.*

Shorter still, if wanted: `Launch tokens on Base. Hide what you hold.` (42) or `Tokens on Base, balances redacted.` (34).

Longer alternatives:

1. Token launchpad on Base. Every token starts in a locked Uniswap v4 pool. Hide what you hold, not who you are. Live on Base Sepolia testnet.  
   *139 characters. Says what it is, the one idea, and that it is testnet.*

2. Pronounced “redacted”. Launch and trade tokens on Base, and keep your balance encrypted. Your address and your trades stay public.  
   *130 characters. Leads with the name, puts the limit of the privacy in the bio itself.*

3. Wallet trackers can see your address. They can’t read an encrypted balance. Token launchpad on Base, live on Base Sepolia testnet.  
   *130 characters. Speaks to the audience first. Most direct, still exact.*

**Location:** `Base` (or leave empty). Not a city: there is no office to point at, and a fake location reads as costume.

**Website:** `rdctd.fun` (confirm it points at the Base Sepolia deployment before the account goes public).

**Avatar / header:** `brand/png/x-avatar-c.png` (the whole logo; chosen by the owner) and `brand/png/x-header-b.png` (see `brand/README.md`). Light versions: `png/x-avatar-c-light.png`, `png/x-header-b-light.png`.

## Posts

Each fits in one post (280). Where a second, short reply makes the post more honest, it is given under it as an optional self-reply.

### Pinned launch post

*274 characters*

```text
Rdctd is a token launchpad on Base.

Every token is born in a Uniswap v4 pool with locked liquidity. Any holder can move their balance into an encrypted one that only they can read.

Hide what you hold, not who you are.

Live on Base Sepolia testnet: rdctd.fun
```

### 1. What the product is

*252 characters*

```text
A launch on Rdctd is one transaction.

Fixed supply of one billion. The whole supply goes into a Uniswap v4 pool against ETH or USDC. The liquidity is locked for good.

No presale, no team allocation, no bonding curve. Every token address ends in dc7d.
```

### 2. What is and is not private

*242 characters*

```text
What Rdctd hides:
- what a private balance holds
- the amount of a private transfer

What it does not hide:
- your address
- that you traded, and how much you bought or sold
- what you move into or out of a private balance

Narrow, and exact.
```

Optional self-reply (215 characters):

```text
Reading the chain closely still tells you something: if you watch every public move into and out of a private balance, you can often estimate what is in it. Sending between private balances is what breaks that link.
```

### 3. How a private buy works

*249 characters*

```text
A private buy, in one transaction: you pay from your wallet, the tokens land in your encrypted balance.

Public: your address, what you paid, how many tokens you got.
Not public: what you hold afterwards.

Only your wallet can read that number back.
```

Optional self-reply (170 characters):

```text
Reading it happens in your browser: your wallet signs a request, the confidential network checks it is you, and the number is decrypted locally. Our servers never see it.
```

### 4. The creator side

*276 characters*

```text
For creators: a buy tax and a sell tax, each 1–10%, fixed at launch, paid in ETH or USDC.

The protocol keeps a tenth of it (at least 0.5%, at most 1% of the trade). The rest goes to you, to public holders, or is burned.

Liquidity is locked. Nobody can pull it, you included.
```

Optional self-reply (187 characters):

```text
If a creator sends part of the tax to holders, only public balances receive it. Tokens in a private balance do not earn it; their share goes to the public holders. Privacy has that price.
```

### 5. Testnet invitation

*271 characters*

```text
Rdctd is live on Base Sepolia testnet.

Launch a token, buy straight into a private balance, send privately, read your own balance back.

It is test ETH, so try to break it and tell us what is unclear. The contracts are not independently audited.

rdctd.fun
```

## Rules for anything written later

- One idea per post. No hashtag walls (none is the default; one, if ever, only when it is the actual topic).
- No emoji in posts, no price talk, no profit or "next 100x" language, no investment advice, no mainnet date, no token of our own.
- Never say anonymous, untraceable, invisible, stealth, private trading or anything that implies the address or the trade is hidden. The line is: hide what you hold, not who you are.
- Say "testnet" whenever a post invites people to use the product.
- The full list of words to avoid is in `brand/README.md`.
