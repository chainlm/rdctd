import type { Metadata } from 'next'
import { LaunchForm } from '@/components/launch/launch-form'

export const metadata: Metadata = { title: 'Launch' }

export default function Page() {
  return <LaunchForm />
}
