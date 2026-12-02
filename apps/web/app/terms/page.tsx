import type { Metadata } from 'next'
import { LegalPage } from '@/components/legal-page'
import { LEGAL } from '@/lib/legal'

export const metadata: Metadata = { title: LEGAL.terms.title }

export default function Page() {
  return <LegalPage doc="terms" />
}
