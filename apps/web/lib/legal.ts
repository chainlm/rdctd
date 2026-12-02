import { BASE_CHAIN, IS_TESTNET } from './config'

// Terms of Use, Privacy Policy and Risk Disclosures. Bump LEGAL_VERSION whenever a change needs every visitor to
// accept again: the consent box reappears for anyone who accepted an older version.
//
// These are the TEST NETWORK texts. They describe a site whose tokens have no value. They were written by the
// project, not by a lawyer, and are not legal advice. A mainnet build must not ship with them: `LEGAL_READY` is false
// there until a reviewed mainnet text replaces this file's content, and the site says so on the legal pages.
export const LEGAL_VERSION = IS_TESTNET ? '2026-12-02' : '2026-12-02m'
export const LEGAL_READY = IS_TESTNET

export type LegalDoc = 'terms' | 'privacy' | 'disclosures'
export interface LegalSection {
  h: string
  p: string[]
}
export interface LegalText {
  title: string
  intro: string
  sections: LegalSection[]
}

const NET = BASE_CHAIN.name

export const LEGAL: Record<LegalDoc, LegalText> = {
  terms: {
    title: 'Terms of Use',
    intro: `These terms cover your use of this site ("the Interface"). The Interface currently runs on ${NET}, a test network. By using it you agree to them.`,
    sections: [
      {
        h: 'What the Interface is',
        p: [
          'The Interface is a website that reads public blockchain data and helps you prepare transactions for a set of smart contracts: a token launchpad built on Uniswap v4, and a third-party confidential token layer. It does not hold your assets, does not execute transactions for you, and cannot reverse one. Every transaction is signed by your own wallet and carried out by the contracts.',
          `On ${NET}, tokens and ETH have no monetary value. Do not pay anyone for them. The test network, the contracts and all balances on it may be reset or abandoned at any time without notice.`,
        ],
      },
      {
        h: 'Who may use it',
        p: [
          'You may use the Interface only if doing so is lawful where you are, you are of legal age there, and you are not a person or in a place subject to sanctions. The Interface blocks access from some countries and its shield router refuses addresses on a sanctions list where one is configured; getting around either is a breach of these terms.',
        ],
      },
      {
        h: 'Tokens are made by their creators',
        p: [
          'Anyone can launch a token here. The operator of the Interface does not create, review, endorse or vouch for any token, its name, its picture, its description or its links. A token appearing on the Interface says nothing about its quality, legality or value. Names and pictures can imitate other projects.',
        ],
      },
      {
        h: 'Fees',
        p: [
          'Launching a token costs a launch fee set in the launchpad contract. Every buy and sell pays the tax its creator chose at launch (between 1% and 10% per side), plus, during a short window after launch, an opening surcharge if the creator enabled it. The protocol takes a part of the tax; the rest goes where the creator directed it. All of this is enforced by the contracts and shown on each token page. Network gas is paid by you.',
        ],
      },
      {
        h: 'Private balances',
        p: [
          'Tokens can be moved into an encrypted balance provided by a third-party confidential token system. That system has its own operators, who can pause it or block addresses, and it depends on infrastructure outside the Interface. If it is unavailable, encrypted balances cannot be read, sent or moved back until it returns. The Interface describes what is and is not hidden on its documentation page; read it before relying on it.',
        ],
      },
      {
        h: 'No advice',
        p: ['Nothing on the Interface is financial, investment, legal or tax advice. Figures shown are computed from public data and can be late, incomplete or wrong.'],
      },
      {
        h: 'No warranty, limited liability',
        p: [
          'The Interface and the contracts are provided as they are, without any warranty. The contracts have not been independently audited. To the fullest extent the law allows, the operator is not liable for any loss arising from your use of the Interface or the contracts, including loss from bugs, from a third party’s systems, from a token’s creator, or from your own mistakes.',
        ],
      },
      {
        h: 'Changes',
        p: ['These terms may change. When a change needs your agreement again, the Interface asks for it before you continue.'],
      },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    intro: 'What the Interface learns about you, and what it does not.',
    sections: [
      {
        h: 'No account',
        p: ['There is no sign-up, no email, no password. You are known to the Interface only by the wallet address you connect.'],
      },
      {
        h: 'What is public anyway',
        p: [
          'A blockchain is a public record. Your wallet address, every launch, buy and sell you make, and every move of tokens into or out of a private balance (with its amount) are visible to everyone, permanently, whether or not you use this site. The Interface reads and displays that record; it does not add to it.',
        ],
      },
      {
        h: 'What stays with you',
        p: [
          'Your private balance is decrypted in your own browser, only when you ask, and is shown only there. The Interface’s servers never receive it. To decrypt, your browser asks the confidential token system’s network, which checks a signature from your wallet; that network necessarily processes the request.',
        ],
      },
      {
        h: 'What the servers see',
        p: [
          'Like any website, the hosting provider and the data API receive your IP address and browser details with each request and may keep them in logs for security and operation. The RPC providers your wallet and this site use also see your IP address and the addresses you query. A country is derived from your IP address to apply the country block; it is not stored by the Interface.',
        ],
      },
      {
        h: 'In your browser',
        p: [
          'The Interface stores a few values in your browser’s local storage: your theme, that you accepted these texts, and your wallet connection state. It sets no advertising or tracking cookies and uses no analytics service.',
        ],
      },
      {
        h: 'Pictures you upload',
        p: ['A token picture you upload is public and permanent: it is written into the token’s on-chain data or pinned to IPFS. Do not upload anything you would not publish.'],
      },
    ],
  },
  disclosures: {
    title: 'Risk Disclosures',
    intro: 'Read this before you launch, buy or hide anything.',
    sections: [
      {
        h: 'Tokens can go to zero',
        p: [
          'Tokens launched here are created by anyone, usually have no purpose beyond trading, and can lose all of their value quickly. Most do. Never put in more than you can lose entirely.',
          `On ${NET} none of this has monetary value in the first place.`,
        ],
      },
      {
        h: 'Tax and the opening window',
        p: [
          'Every trade pays the token’s tax, on the way in and on the way out. A token with a 10% tax on each side costs you about a fifth of your money in a round trip before the price has moved. During the first seconds after a launch, buys can pay a surcharge of up to 99%. The trade panel shows the tax that applies at that moment; check it.',
        ],
      },
      {
        h: 'Liquidity is locked, forever',
        p: ['The whole supply sits in one pool that nobody can withdraw from, including the creator. That removes one kind of rug pull. It does not make a token valuable, and it means a mistaken launch cannot be undone.'],
      },
      {
        h: 'The contracts are not audited',
        p: [
          'The launchpad contracts are a port of a suite that runs in production elsewhere, with additions of our own (a swap router, a first-buy adapter and the shield router). The port and the additions are tested by the project but have not been reviewed by an independent auditor. A bug could lose funds.',
        ],
      },
      {
        h: 'One key controls the settings',
        p: [
          'A single wallet owns the launchpad. It can pause new launches, change the launch fee, register or remove quote assets, change the tax policy for future launches and set which contracts are excluded from holder payouts. It cannot take tokens from a pool or from you, and it cannot change the tax of a token that is already launched. If that key is lost or stolen, those settings are too.',
        ],
      },
      {
        h: 'What privacy does and does not hide',
        p: [
          'A private balance hides how much you hold and the amounts of transfers between private balances. It does not hide your address, that you bought, how much you bought, that you moved tokens into or out of a private balance or how many, or that you have a private balance at all. Someone watching the chain can often estimate a private balance from the public moves around it.',
        ],
      },
      {
        h: 'The privacy layer is someone else’s',
        p: [
          'Private balances are kept by a third-party confidential token system. Its operators can pause it and can block addresses. Reading, sending and unwrapping a private balance need that system’s off-chain network; while it is down you cannot do any of them, which also means you cannot sell what you hold privately. If the system failed permanently, tokens held in it could be lost.',
        ],
      },
      {
        h: 'Private tokens earn no holder share',
        p: ['Where a token pays part of its tax to holders, only tokens held in the open count. Tokens in a private balance earn nothing, and their part goes to the public holders.'],
      },
      {
        h: 'The asset a token is paired with',
        p: ['A token is priced in its pair asset (ETH, USDC or another registered asset). If that asset is paused, frozen or loses its value, so does every pool paired with it. Assets issued by a company can usually be frozen by that company.'],
      },
      {
        h: 'Displayed data can be wrong',
        p: ['Prices, charts and balances come from an index that follows the chain a few seconds behind, and dollar figures use an external price feed. They can be late or mistaken. The chain itself is the record.'],
      },
    ],
  },
}
