import type { Metadata } from 'next'
import { LegalPage } from '@/components/legal-page'
import { LEGAL } from '@/lib/legal'

export const metadata: Metadata = { title: LEGAL.privacy.title }

export default function Page() {
  return <LegalPage doc="privacy" />
}
