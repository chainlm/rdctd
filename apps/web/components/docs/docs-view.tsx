import Link from 'next/link'
import { Redacted } from '@/components/redacted'
import { IS_TESTNET } from '@/lib/config'

const SECTIONS = [
  { id: 'launch', label: 'How a launch works' },
  { id: 'tax', label: 'Trading and tax' },
  { id: 'private', label: 'Private balances' },
  { id: 'visible', label: 'What is private' },
  { id: 'earn', label: 'Earning from a token' },
  { id: 'trust', label: 'Who you are trusting' },
]

// One row per thing a user can do: what anyone watching the chain learns, and what they do not.
const VISIBLE: { action: string; pub: string; hidden: string | null }[] = [
  { action: 'Buy into your wallet', pub: 'Your address, what you paid, how many tokens you got', hidden: null },
  { action: 'Buy into your private balance', pub: 'Your address, what you paid, how many tokens you got', hidden: 'What you hold afterwards' },
  { action: 'Make tokens private', pub: 'Your address and how many you moved in', hidden: 'Your private balance after the move' },
  { action: 'Send privately', pub: 'Your address, the recipient’s address, that a transfer happened', hidden: 'The amount' },
  { action: 'Make tokens public', pub: 'Your address and how many you moved out', hidden: 'What is left in your private balance' },
  { action: 'Hold privately', pub: 'That your address has a private balance of the token', hidden: 'How much' },
  { action: 'Sell', pub: 'Your address, how many you sold, what you received', hidden: null },
  { action: 'Across a token', pub: 'The total held in private balances', hidden: 'Who holds how much of it' },
]

function H({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="chatcn-text-20 scroll-mt-24 font-semibold tracking-tight">
      {children}
    </h2>
  )
}
const P = ({ children }: { children: React.ReactNode }) => <p className="text-chatcn-fg-muted chatcn-text-15 leading-7">{children}</p>

export function DocsView() {
  return (
    <div className="mx-auto grid max-w-[68rem] grid-cols-1 gap-10 px-4 pt-8 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <nav aria-label="On this page" className="lg:sticky lg:top-20 lg:self-start">
        <p className="chatcn-text-12 text-chatcn-fg-subtle mb-2">On this page</p>
        <ul className="chatcn-text-13 flex flex-col gap-1.5">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="text-chatcn-fg-muted hover:text-chatcn-fg">
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <article className="flex min-w-0 max-w-2xl flex-col gap-10">
        <header>
          <h1 className="chatcn-text-32 font-semibold tracking-tight">How it works</h1>
          <p className="text-chatcn-fg-muted chatcn-text-16 mt-2">
            Rdctd is a token launchpad on Base. Tokens trade in the open, in pools nobody can drain. What you hold can be kept private.
          </p>
          {IS_TESTNET && <p className="bg-chatcn-amber-bg text-chatcn-amber rounded-chatcn-md chatcn-text-13 mt-4 px-3 py-2">This site runs on a test network. Tokens and ETH here have no value.</p>}
        </header>

        <section className="flex flex-col gap-3">
          <H id="launch">How a launch works</H>
          <P>
            A launch is one transaction. It creates the token with a fixed supply of one billion, opens a Uniswap v4 pool against ETH or USDC, and places the whole supply in that pool. There is no presale, no team allocation and no bonding curve to graduate from: the token trades in its final pool from the first block.
          </P>
          <P>The liquidity is locked for good. Nobody can withdraw it, including the creator. The name, symbol, supply and tax are fixed at launch. Every token’s address ends in dc7d, which is how you can tell it was launched here.</P>
          <P>The creator may buy in the same transaction as the launch, before anyone else can trade. That first buy is public and lands in the creator’s wallet, where everyone can see it.</P>
        </section>

        <section className="flex flex-col gap-3">
          <H id="tax">Trading and tax</H>
          <P>
            Every buy and every sell pays a tax, set separately for each side by the creator at launch, between 1% and 10%. The tax is collected in the pair asset (ETH or USDC). The protocol takes a tenth of it, but never less than 0.5% and never more than 1% of the trade. The creator decides where the rest goes: to themselves, to holders, or burned.
          </P>
          <P>
            If the creator turned on opening protection, buys in the first 20 seconds pay a surcharge that starts at 99% and falls to the normal tax. It exists to make sniping a launch unprofitable. The extra goes to the protocol, not the creator. The trade panel always shows the tax that applies right now.
          </P>
        </section>

        <section className="flex flex-col gap-3">
          <H id="private">Private balances</H>
          <P>
            Any token launched here can be held in a private balance: an encrypted balance that only its owner can read. On the chain, where your balance would be, there is only this: <Redacted ch={10} />
          </P>
          <P>
            You can buy straight into a private balance, in one transaction, so your wallet never shows the tokens. You can also move tokens you already hold into it, send from one private balance to another, and move tokens back to your wallet to sell them.
          </P>
          <P>
            Reading your own balance happens in your browser. Your wallet signs a request, the confidential network checks it is you, and the number is decrypted locally. This site’s servers never see it.
          </P>
        </section>

        <section className="flex flex-col gap-3">
          <H id="visible">What is private</H>
          <P>Privacy here is narrow and exact. It hides balances and the amounts of private transfers. It does not hide who you are or that you traded.</P>
          <div className="bg-chatcn-card shadow-chatcn-border rounded-chatcn-lg overflow-x-auto">
            <table className="chatcn-text-13 w-full min-w-[36rem] border-collapse text-left">
              <thead>
                <tr className="text-chatcn-fg-subtle border-chatcn-border chatcn-text-12 border-b">
                  <th scope="col" className="px-4 py-2.5 font-normal">When you</th>
                  <th scope="col" className="px-4 py-2.5 font-normal">Anyone can see</th>
                  <th scope="col" className="px-4 py-2.5 font-normal">Nobody else can see</th>
                </tr>
              </thead>
              <tbody>
                {VISIBLE.map((r) => (
                  <tr key={r.action} className="border-chatcn-border border-b align-top last:border-b-0">
                    <th scope="row" className="px-4 py-3 font-medium">{r.action}</th>
                    <td className="text-chatcn-fg-muted px-4 py-3">{r.pub}</td>
                    <td className="px-4 py-3">{r.hidden ?? <span className="text-chatcn-fg-subtle">Nothing</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <P>Someone who watches every public move into and out of your private balance can often work out roughly what is in it. Sending between private balances is what breaks that link.</P>
        </section>

        <section className="flex flex-col gap-3">
          <H id="earn">Earning from a token</H>
          <P>Creators earn their share of the tax on every trade. It accrues in the pair asset and can be claimed at any time from the profile page.</P>
          <P>
            Where a creator gave holders a share, it is paid to wallets holding the token in the open, above a minimum. Tokens in a private balance do not earn it: their part goes to the public holders. Keeping a balance private has that price.
          </P>
        </section>

        <section className="flex flex-col gap-3">
          <H id="trust">Who you are trusting</H>
          <P>The pools are Uniswap v4. The launch contracts are a port of a suite that runs in production on Base, plus three contracts written for this site. The port and the additions are tested by the project and have not been independently audited.</P>
          <P>One wallet owns the launchpad. It can pause new launches and change settings for future ones. It cannot touch a pool, change the tax of an existing token, or move anyone’s tokens.</P>
          <P>
            Private balances are kept by Inco’s confidential token system, which has its own operators. They can pause it or block addresses, and reading or moving a private balance needs their network to be up. The{' '}
            <Link href="/disclosures" className="text-chatcn-fg underline underline-offset-4">
              Risk Disclosures
            </Link>{' '}
            say what that means for you.
          </P>
        </section>
      </article>
    </div>
  )
}
