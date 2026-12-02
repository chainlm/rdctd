import Link from 'next/link'
import { buttonVariants } from '@/components/ui/chatcn/button'
import { LEGAL, LEGAL_READY, LEGAL_VERSION, type LegalDoc } from '@/lib/legal'
import { cn } from '@/lib/utils'

const DOCS: { doc: LegalDoc; href: string }[] = [
  { doc: 'terms', href: '/terms' },
  { doc: 'privacy', href: '/privacy' },
  { doc: 'disclosures', href: '/disclosures' },
]

export function LegalPage({ doc }: { doc: LegalDoc }) {
  const text = LEGAL[doc]
  return (
    <article className="mx-auto max-w-3xl px-4 pt-8">
      <nav aria-label="Legal documents" className="bg-chatcn-inset rounded-chatcn-md flex w-max max-w-full gap-0.5 overflow-x-auto p-0.5">
        {DOCS.map((d) => (
          <Link
            key={d.doc}
            href={d.href}
            aria-current={d.doc === doc ? 'page' : undefined}
            className={cn(buttonVariants({ variant: 'ghost', size: 'md' }), 'whitespace-nowrap', d.doc === doc && 'bg-chatcn-card text-chatcn-fg shadow-chatcn-xs hover:bg-chatcn-card')}
          >
            {LEGAL[d.doc].title}
          </Link>
        ))}
      </nav>
      <h1 className="chatcn-text-32 mt-6 font-semibold tracking-tight">{text.title}</h1>
      <p className="text-chatcn-fg-muted chatcn-text-16 mt-2">{text.intro}</p>
      {!LEGAL_READY && (
        <p role="note" className="bg-chatcn-amber-bg text-chatcn-amber rounded-chatcn-md chatcn-text-13 mt-5 px-3 py-2">
          This text was written for the test network and has not been reviewed for a network where tokens have value.
        </p>
      )}
      <div className="mt-8 flex flex-col gap-8">
        {text.sections.map((s) => (
          <section key={s.h}>
            <h2 className="chatcn-text-18 font-semibold tracking-tight">{s.h}</h2>
            <div className="text-chatcn-fg-muted chatcn-text-15 mt-2 flex flex-col gap-3 leading-7">
              {s.p.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="rd-num text-chatcn-fg-subtle chatcn-text-12 mt-10">Version {LEGAL_VERSION}</p>
    </article>
  )
}
