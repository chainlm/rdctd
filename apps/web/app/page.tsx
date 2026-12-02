import { Intro } from '@/components/tokens/intro'
import { LiveFeed } from '@/components/tokens/live-feed'
import { TokenList } from '@/components/tokens/token-list'

export default function Home() {
  return (
    <>
      <Intro />
      <div className="mx-auto mt-4 grid max-w-[84rem] grid-cols-1 items-start gap-4 px-4 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0">
          <TokenList />
        </div>
        <LiveFeed className="min-w-0" />
      </div>
    </>
  )
}
