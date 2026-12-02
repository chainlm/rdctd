# ballast — Mimari (v2)

Kararların kendisi için bkz. [LAUNCHPAD.md](LAUNCHPAD.md). Bu belge launchpad'in parçalarının nasıl bağlandığını
anlatır. Floors ürünü `floor-product-v1` etiketinde durur.

## Katmanlar

```
┌──────────────┐   wagmi/viem    ┌────────────────────────── GIWA Sepolia (91342) ──────────────────────────┐
│  apps/web    │ ──────────────▶ │  LaunchFactory ──▶ LaunchTokenDeployer ──CREATE2──▶ LaunchToken (…cccc)    │
│  Next.js     │  Flashblocks    │      │   └──▶ DividendDeployer ──clone──▶ Dividend (isteğe bağlı)          │
│              │                 │      │  LaunchValidation (new) · LaunchOperations (bağlı kütüphane)        │
│              │ ── swap ──────▶ │  SwapRouter ──▶ PoolManager ◀══▶ LaunchHook (vergi, kilit)               │
│              │                 │  LaunchBuyAdapter (ilk alım)              FeeEscrow (ERC-6909, pull)      │
│              │ ◀── REST ────┐  │  DojangGate ──▶ DojangScroll · AnnouncementRegistry · DividendClaimHelper│
└──────────────┘              │  └──────────────────────────────────────────────────────────────────────────┘
                       ┌──────┴───────┐        ▲ eth_getLogs / eth_call
                       │ apps/indexer │ ───────┘
                       │ Ponder 0.17  │ ──▶ PostgreSQL
                       └──────────────┘
        packages/sdk: ABI'ler, adresler, ücret matematiği, tuz madenciliği, havuz anahtarları (web + indexer ortak)
```

Zincire yazan bir servis yoktur: ücretler swap içinde bölünür, ödemeler alıcının (ya da herhangi birinin) çağırdığı
pull işlemleridir, anti-snipe azalışı `block.timestamp`'ten hesaplanır.

## Kontratlar (`contracts/src/launchpad`)

| Kontrat | Görev |
|---|---|
| `LaunchFactory` (+ `LaunchFactoryBase`, `LaunchFactoryCore`) | Giriş noktası: `createLaunch` / `createLaunchAndBuy`, quote kaydı ve açılış tick'leri, `priceUpdater`, lansman anahtarı, vergi politikası, bant şablonu, arz ve tick spacing, `configVersion`, creator hakları kaydı ve devri, meta veri düzenleme, dividend yönetimi, `creatorAdmin`. `Ownable2Step`. |
| `LaunchValidation` | Durumsuz doğrulama ve tek taraflı likiditenin hesabı (`resolveSeedPositions`, `validateFactoryWiring`, `previewTaxConfiguration`); factory'nin kurucusu `new` ile kurar. |
| `LaunchOperations` | Lansmanın yürütme yolu (`create`, creator hakları, politika); `public` fonksiyonlu **harici kütüphane**, factory'nin bağlamında çalışır. Factory'yi 24.576 baytın altında tutmak için ayrıdır. |
| `LaunchHook` (+ `BaseHook`) | Bütün lansman havuzlarının tek v4 hook'u: havuzu yalnızca factory açar, likiditeyi yerleştirir ve kilitler, her swap'te vergiyi alır ve böler, anti-snipe, ücret slotları, ilk alım bağlamı, `effectiveFeeRates`. Havuz başına koşullar `poolConfig`'de donar. Ballast eklemesi: `dojangGate`. |
| `FeeEscrow` | Pull defteri: `owed[alıcı][varlık]`; yalnızca hook yazar. Fon PoolManager'da escrow'un ERC-6909 alacağı olarak durur; `claimFor(alıcı, varlık)` (herkes tetikler, alıcıya öder), `claimTo(varlık, hedef)`. |
| `LaunchTokenDeployer` / `LaunchToken` | CREATE2 ile sabit arzlı ERC-20; arzın tamamı hook'a. Sahipsiz; meta veri yalnızca `metadataEditable` ise factory üzerinden. Dividend bağlıysa her transfer `setShare` çağırır. |
| `Dividend` / `DividendDeployer` / `DividendClaimHelper` | Lansman başına holder dividend'i (EIP-1167 klon, reward-debt muhasebesi); klon dağıtıcısı; birden çok lansmandan tek işlemde çekim (≤ 64). |
| `LaunchConsent` | Entegratör kontratına lansman onayı sorar (50k gaz `staticcall`, `LAUNCH_REJECTED` reddeder). |
| `AnnouncementRegistry` | Creator duyuruları (yalnızca olay). |
| `FeeMath`, `LaunchConstants` | Bütün ücret matematiği ve sabitler (ölçekler, sınırlar, `0x…dEaD`). |
| `LaunchBuyAdapterBase` | İlk alım adaptörlerinin ortak gövdesi (fon çekme, token'ı creator'a gönderme, artık kontrolü). |
| `periphery/SwapRouter` | Ballast'ın: tek havuzlu v4 router, `swapExactInputSingle` / `swapExactOutputSingle`; ETH ya da ERC-20, `amountOutMinimum` / `amountInMaximum`, `deadline`, alıcı serbest. `hookData`'nın 0. kelimesine ödeyeni yazar, 1. kelime hook'un `comment`'idir. Sahipsiz, ücretsiz, bakiye tutmaz. |
| `periphery/LaunchBuyAdapter` | Ballast'ın: `createLaunchAndBuy`'da creator'ın ilk alımı, lansman havuzunda tek atlama, SwapRouter üzerinden (fon varlığı quote olmalı; `routeData` = hook'a gidecek `hookData`, ≥ 64 bayt). |
| `DojangGate` | Ballast'ın: `isVerified`, `surchargeExempt(sender, hookData)` (yalnızca güvenilen SwapRouter'ın ödeyen etiketine inanır), `checkCreator`; Dojang adresi, attester'lar (≤ 8), router ve creator anahtarı factory sahibinde. Muafiyet bugün kapalı: sahip 2026-11-26'da (blok 42042260) güvenilen router'ı `0x0` yaptı, böylece kimse Dojang ile muaf olmaz; creator'ın lansman işlemindeki ilk alımı yine muaftır (hook'un kendi kuralı). Açmak: `setSwapRouter(<SwapRouter>)`. LAUNCHPAD.md §7. |

### Deploy sırası ve bağlantı kontrolleri

`script/LaunchDeployLib.sol` (`_deployLaunchpad`), testlerle ortak:

1. `LaunchHook(poolManager, deployer)`: CREATE2 ile, adresin düşük 14 biti izin bitlerine eşit olacak şekilde
   madenlenmiş tuzla (kanonik `0x4e59b44847b379578588920cA78FbF26c0B4956C` fabrikası).
2. `FeeEscrow(poolManager, hook)` → `LaunchTokenDeployer(deployer)` → `DividendClaimHelper(hook)` →
   `Dividend(WETH, claimHelper)` implementasyonu → `DividendDeployer(deployer, impl)`.
3. `LaunchFactory(poolManager, hook, tokenDeployer, dividendDeployer, FactoryInitialization)`; kurucu
   `LaunchValidation`'ı kendisi kurar. `LaunchOperations` forge tarafından önce kurulur ve bağlanır.
4. `hook.initialize(factory, escrow)` (yalnızca hook deployer'ı, bir kez) → `tokenDeployer.initializeFactory` →
   `dividendDeployer.initializeFactory` → `AnnouncementRegistry(factory)` + `factory.setAnnouncementRegistry`.
5. `SwapRouter(poolManager)` → `LaunchBuyAdapter(factory, hook, poolManager, swapRouter)` →
   `factory.setLaunchBuyAdapter`.
6. `DojangGate` → `initialize(factory)` → `setSwapRouter` → `setDojang` → `hook.setDojangGate` (patch uygulandıysa).
7. `setPriceUpdater` (verildiyse) → `registerQuote(ETH, açılış tick'i)` → `setLaunchCreationEnabled(true)` (bütün
   bağlantıyı yeniden doğrular, `validateFactoryWiring`) → BALLAST genesis → `LAUNCH_ENABLED=false` ise kapat →
   `transferOwnership(admin)` (admin `acceptOwnership` çağırır).

Karşılıklı kontroller her yerdedir: escrow, deployer'lar, claim helper ve adaptör hook/factory'yi doğrular; factory
lansmanı açarken hepsini yeniden okur.

### Hook izin bitleri

`beforeInitialize` (1<<13) | `beforeAddLiquidity` (1<<11) | `beforeRemoveLiquidity` (1<<9) | `beforeSwap` (1<<7) |
`afterSwap` (1<<6) | `beforeSwapReturnDelta` (1<<3) | `afterSwapReturnDelta` (1<<2) = **`0x2ACC`**. `BaseHook`
kurucusu `Hooks.validateHookPermissions` çalıştırır: yanlış adreste kurulum geri döner. Havuz LP ücreti 0 (dinamik
değil).

### Harici kütüphane bağlama

`LaunchOperations` satır içine alınmaz, bağlanır; yalnızca `LaunchFactory`'ye. `forge script` kütüphaneyi aynı
yayında kurup bağlar. `forge create` ya da doğrulama için:
`--libraries src/launchpad/LaunchOperations.sol:LaunchOperations:<adres>` (adres deploy JSON'unda
`operationsLib`). `LaunchValidation` bağlama istemez.

### Bir lansmanın yolu

1. Site `quoteConfig`, `configVersion`, `taxPolicy` okur; yapılandırmayı `previewTaxConfiguration` ile doğrular.
2. `launchTokenInitCodeHash(params)` ile init code hash alınır; tuz tarayıcıda madenlenir (`mineCreatorSaltAsync`,
   adres `0xcccc` ile biter, tuz gönderen cüzdana bağlı).
3. `createLaunch{value: nativeLaunchFee}(params)` ya da `createLaunchAndBuy{value: fee + amountIn}(params, buy)`.
   Factory doğrular (sürüm, son tarih, quote, vergi, alıcıların protokol adresi olmaması, adres eki), token'ı basar,
   gerekiyorsa dividend klonunu kurar, havuzu açılış tick'inden başlatır, `hook.registerPool` ile koşulları dondurur,
   `hook.seedLiquidity` ile arzı tek taraflı yerleştirir, creator haklarını kaydeder, token'ı duyuru kaydına yazar,
   `LaunchTaxConfigured` ve `Launched` yayımlar.
4. İlk alım varsa hook bağlamı kurar (`poolId`, `swapCaller = SwapRouter`), adaptör SwapRouter ile tek bir
   exact-input swap gönderir; hook swap'i bağlamla eşleştirir, anti-snipe ek payından muaf tutar ve creator'ın
   bakiyesinin tam `amountOut` kadar arttığını denetler (`LaunchBuyExecuted`).

### Bir swap'in yolu

`SwapRouter.swapExactInputSingle` (ya da exact-output) → `PoolManager.unlock` → `swap`: `beforeSwap` sabitlenen
taraftan ücreti alır (anti-snipe penceresinde exact-output reddedilir), `afterSwap` diğer taraftan alır, havuzun tam
dolduğunu denetler, quote ücretini escrow'a ERC-6909 olarak basar ve alıcılara böler, yakım payını `0x…dEaD`'e yazar,
`Trade` yayımlar. Router ödenecek olanı öder, alınacak olanı alıcıya aldırır, kullanılmayan ETH'yi iade eder.

## Indexer (`apps/indexer`)

- Ponder 0.17, PostgreSQL (sunucuda projenin kendi Postgres'i) ya da PGlite (yerel). Adresler ve başlangıç bloğu
  `contracts/deployments/launchpad/<chainId>.json`'dan SDK üzerinden.
- İzlenen kontratlar: `LaunchFactory`, `LaunchHook`, `FeeEscrow`, `AnnouncementRegistry`, `PoolManager` (`Initialize`,
  `Swap`; havuz kimliği önceden süzülemediği için hepsi okunur, yalnızca bizimkiler tutulur), factory deseniyle her
  `LaunchToken` (`Launched`'dan) ve her `Dividend` (`DividendInitialized`'dan).
- İşlem satırı üç olaydan kurulur: PoolManager `Swap` + hook'un `Trade`'i + aynı swap'in `BurnTaxCredited`'i.
  `trade.trader` = `tx.from`, `trade.executor` = PoolManager'ı çağıran kontrat (router / adaptör).
- ETH eşdeğerleri (`src/quotes.ts`): her quote'un bir fiyat kaynağı vardır. Kendiliğinden: ETH ve WETH 1:1; Ballast'ta
  çıkmış bir token (BALLAST ya da quote olarak kullanılan başka bir lansman) kendi havuz fiyatından, kendi quote'u
  üzerinden. Ayarla: `eth` (1:1), `usd` (1 dolar; Chainlink ETH/USD,
  `src/ethusd.ts`: indekslerken bloğun dayandığı Ethereum bloğunun zamanındaki tur, L1Block predeploy'undan; API'de
  güncel değer), `fixed` (sabit, `ethPerUnitWei`), `v4pool` (bir v4 havuzunun
  StateView'dan okunan anlık fiyatı, karşı varlık yine bu kurallarla fiyatlanır). Ayarlar iki yerden gelir ve adres
  başına birleşir: `QUOTE_PRICES` ortam değişkeni (JSON, `{"<adres>":{"kind":"usd"}}`; çalışılan zincir için; `none`
  kod içi bir varsayılanı kapatır; sıkı doğrulanır, hatalı değer ya da giriş loglanıp yok sayılır) kod içi
  varsayılanların (`QUOTE_PRICE_DEFAULTS`, zincir kimliği → adres; testnet USDC burada) üstüne yazar. Ortam değeri
  Ponder'ın build kimliğine girmez: değiştirmek yeniden başlatmadır, yeniden indeksleme değil; ama kaynaktan önce
  indekslenmiş işlemlerin ETH değeri bir sonraki yeniden indekslemeye kadar 0 kalır, bu yüzden kaynak pair'in ilk
  lansmanından önce verilir. Kod içi tabloyu değiştirmek indexer'ı bir kez yeniden indeksletir. Kaynağı olmayan
  quote'un ETH eşdeğeri 0'dır. `priceKindOf` bir quote'un neyle fiyatlandığını söyler (`eth`, `usd`, `fixed`,
  `v4pool`, `launch`, `none`; API'de `/quotes`'a `priceKind` olarak eklenmek üzere).
- Tablolar: `pool`, `token`, `token_metadata`, `trade`, `position`, `candle`, `holder`, `escrow_credit`,
  `escrow_balance`, `fee_slot`, `dividend`, `dividend_holder`, `announcement`, `quote_asset`, `policy`, `protocol`,
  `stat_bucket`, `bucket_trader`, `trader`, `protocol_account`.
- `position` (cüzdan × token): yalnızca işlemlerden; alım brüt harcamayı maliyete ekler, satış ağırlıklı ortalama
  maliyeti düşer ve kalanı realize kâr/zarar yazar. Gerçekleşmemiş = elde × fiyat − maliyet (API ekler).
- `escrow_credit` (alıcı × varlık × token) ve `escrow_balance` (alıcı × varlık, `FeeEscrow.owed`'un karşılığı).
- API (yalnızca GET, bellek önbellekli, veritabanına giden istekler IP başına sınırlı; tüm bigint'ler ondalık dizgi;
  önbellek ve CDN: aşağıda "Zincir okuma ve önbellek"):
  - `/lag` (son indekslenen blok, zincir başı, saniye/blok farkı, son işlem, `build`), `/prices` (ETH/USD, Ethereum
    mainnet Chainlink, dakikada bir), `/stats`, `/stats/series?interval=3600|86400&since=`, `/stats/leaders?since=`.
  - `/quotes` (kayıtlı quote'lar, tick'leri ve `ethPerUnitWei`: bir birimin ETH fiyatı, site USD'yi bundan hesaplar), `/policy` (vergi politikası, arz, tick spacing, lansman ücreti,
    lansman anahtarı, bantlar, adaptör).
  - `/tokens/count?quote=&q=&exclude=` (bir listenin toplam token sayısı; sitenin sayfa numaraları bundan gelir).
  - `/tokens?sort=new|mcap|volume|volume24h|change24h|active&quote=&q=&ids=&exclude=&limit=&offset=&spark=1` (her satırda 24
    saatlik alanlar: `volume24hWei`, `volume24hEthWei`, `trades24h`, `change24hBps`, `price24hAgoWei`,
    `mcap24hAgoWei`).
  - `/tokens/:a` (`token`, `pool`, `feeSlots`, `dividend`, `policy`), `/tokens/:a/trades?before=&limit=`,
    `/tokens/:a/candles?interval=60|300|900|3600|14400|86400&since=`, `/tokens/:a/holders?protocol=1`,
    `/tokens/:a/announcements`, `/tokens/:a/fees` (toplamlar, quote, alıcı başına yazılan/çekilen, slotlar).
  - `/trades/recent`, `/accounts/:a` (holdings + pozisyon ve gerçekleşmemiş PnL, kapanmış pozisyonlar, işlemler,
    lansmanlar, escrow bakiyeleri ve kaynakları, dividend pozisyonları ve şu an çekilebilir tutar, trader özeti,
    `firstSeenAt`), `/accounts/:a/value?range=7d|30d|90d|all`.
  - `/live`: canlı güncelleme akışı (Server-Sent Events; aşağıda "Canlı güncelleme").
  - `/sql`, `/graphql` kapalı; Ponder'ın `/health`, `/ready`, `/status` uçları olduğu gibi.
- Sunucuda iki indexer yuvası (mavi/yeşil) ve ayrı bir API konteyneri vardır. Yuva `ballast_<yuva>_<indexing id>`
  şemasına indeksler; indexing id (`scripts/indexing-id.sh`) yalnızca indeksi belirleyen dosyaların hash'idir
  (handler'lar, şema, config, SDK, deployment dosyaları, ponder yaması ve sürümü). API (`src/api`), testler, belgeler ya
  da başka uygulamalar değişince id aynı kalır: yuva kendi şemasında kaldığı yerden sürer (Ponder'ın crash recovery'si,
  ~25 sn). Id değişince boştaki yuva yeni şemaya baştan indeksler, canlı yuva bu sırada hizmet verir; yeni yuva
  yetişince Ponder `ballast_live` views şemasını tek transaction'da ona çevirir. Herkese açık API `ponder serve
  --schema ballast_live`'dır, indekslemez, saniyede açılır. Eski şemaları yuva açılışta kendisi temizler (canlı ve
  bir önceki kalır, `scripts/indexer-entry.mjs`); `ponder_sync` RPC önbelleği ortak ve kalıcıdır. Ayrıntı ve sahip
  adımları: `deploy/coolify/README.md`, "Indexer: mavi/yeşil".

## X lansman botu (`apps/xbot`)

`@LaunchBL`'i etiketleyen gönderilerden token basar. 15 sn'de bir mention'ları okur (X API, OAuth 1.0a, kullandıkça
öde), gönderiyi Claude Haiku ile şemaya bağlı ayrıştırır (ad, ticker, `tax N%`, `holders N%`; model yalnızca alan
çıkarır, kurallar belirleyicidir), X kullanıcısı için Privy'de gömülü cüzdan açar (ya da bulur), görseli Pinata'ya
pinler, salt'ı madenler ve `createLaunch(creator = kullanıcının cüzdanı)` gönderir; gönderiye tek şablon yanıt
(EN/KO) ile token sayfasının linkini yazar (yanıtlar yapay zekâ yazımı değildir). Kayıt: `ballast_app.x_launches`,
`ballast_app.xbot_state`. Limitler: hesap yaşı/takipçi, hesap başına günlük, saatlik toplam, aynı ticker 24 s,
`XBOT_ENABLED` ve `paused` kapama anahtarları, `XBOT_DRY_RUN`. Harcama sınırı: son 24 saatte ödenen lansman ücreti +
gaz hediyesi `XBOT_DAILY_BUDGET_WEI`'yi (varsayılan 0,1 ETH) aşacaksa ya da cüzdan `XBOT_MIN_BALANCE_WEI`'nin
(0,0015 ETH) altındaysa lansmanlar bekler (yanıt yok; kuyruk süresi dolunca tek "meşgul" yanıtı), durum bir kez
loglanır ve koşul kalkınca kendiliğinden sürer. Tablolar ağa göre ayrıdır: `x_launches` satırları `chain_id` taşır
(anahtar `(chain_id, tweet_id)`), `xbot_state` anahtarları `<anahtar>:<chainId>`; aynı veritabanındaki testnet ve
mainnet botu birbirinin satırlarını görmez, `paused` ikisini birden durdurur. Yeni cüzdana küçük bir gaz hediyesi
(`XBOT_GAS_GIFT_WEI`); 6 saatte bir `FeeEscrow.claimFor` ile biriken ücreti kullanıcı cüzdanına iter. Kullanıcı
siteye X ile girer (Privy), aynı cüzdanla ücretini çeker. Ayrıntı: `apps/xbot/README.md`, `docs/TWEET-LAUNCH-RESEARCH.md`.

**Ücretin bir X hesabına gitmesi.** Lansman formunda bir ücret slotunun alıcısı adres yerine `@handle` olabilir. Site
sunucusu (`apps/web/app/api/x/resolve`, aynı origin + istek sınırı) handle'ı botun iç portuna sorar
(`POST http://xbot:8080/x/resolve`, `src/resolve.ts`): bot handle'ın kalıcı X kimliğini X API'den okur
(`GET /2/users/by/username/:handle`), Privy'de o kimliğin gömülü cüzdanını bulur ya da oluşturur ve sonucu
`ballast_app.x_accounts`'a yazar (handle 15 dk önbellekte). Slotun alıcısı ve admin'i bu
cüzdandır: kontrat değişmez, creator sonradan ücreti başka yere çeviremez, kullanıcı adı değişse de cüzdan aynı kalır.
Hesabın sahibi siteye X ile girince aynı cüzdana ulaşır ve ücretini kendi gas'ıyla çeker (bu akışta gas hediyesi ve
otomatik ücret itme yoktur). Token sayfası alıcının hangi X hesabı olduğunu `apps/web/app/api/x/accounts` üzerinden
bu tablodan okur: eşleşme sunucudadır, lansmanı yapanın beyanına dayanmaz. `XBOT_INTERNAL_TOKEN` ayarlıysa bot bu iki ucu yalnızca `Authorization: Bearer <token>` ile cevaplar (sabit zamanlı
karşılaştırma, yoksa 401) ve site ziyaretçiyi `X-Client` ile iletir: X'e giden aramalar saatte toplam 600, ziyaretçi
başına 20 ile sınırlıdır (`XRESOLVE_MAX_PER_HOUR`, `XRESOLVE_MAX_PER_CALLER_HOUR`; bilinen cevaplar sayılmaz). Token
sayfası creator slotunu yalnızca alıcısı token'ın şu anki creator'ıysa etiketler (creator slotu
`setCreatorFeeRecipient` ile herhangi bir cüzdana çevrilebildiği için). Bot aynı portta bu tabloyu cüzdana göre de döner (`POST /x/accounts`, yeni arama yapmaz); sitenin veritabanı olmadığı yerel çalışmada `/api/x/accounts` bunu kullanır. Yerelde yalnızca aramayı çalıştırmak için `pnpm --filter @ballast/xbot resolve` (bot döngüsü yok, veritabanı yok, cevaplar `apps/xbot/.resolve-cache.json`'da). Lansmanı yapan creator haklarını da bir alıcıya verebilir (`creator` = o cüzdan). Botun bu portu dışarı açık değildir.

**Monitör** (`src/monitor`, README "Monitor"). Botla aynı süreçte, `XBOT_ENABLED`'dan bağımsız, salt okunur (anahtar
yok, işlem yok): dakikada bir `eth_getLogs` ile factory, hook, DojangGate ve dividend takipçilerinin sahip seviyesindeki
olaylarını okur (10 bloklu aralıklar; "range too large" cevabında aralık yarıya iner), her işlem için tek alarm (eski →
yeni, explorer bağlantısı, gönderen beklenen sahip/`priceUpdater`/creator admin/deployer değilse CRITICAL); 10 dk'da
bir olması gereken ayarları (sahip, bekleyen devir, `priceUpdater`, protokol ücret alıcısı), dakikada bir canlılığı
(API `/health`, site, indexer `/lag`, bot döngüsü, RPC) denetler. Alarmlar `ALERT_WEBHOOK_URL`'e (keeper'ın biçimi,
Slack/Discord), yoksa loga. İmleç `ballast_app.xbot_state` (`monitor:<chainId>`); ilk açılış zincirin ucundan ya da
`MONITOR_FROM_BLOCK`'tan (`deploy` = kurulum bloğu). Kontrat adresleri ve beklenen sahip/hazine deployment JSON'undan.

**Airdrop puanları** (`src/points`, README "Airdrop points"). Yine aynı süreçte, `XBOT_ENABLED`'dan bağımsız: dakikada
bir sezonun tamamını indexer'ın views şemasındaki (`ballast_live`) ham işlemlerden en yeni kural sürümüyle yeniden
hesaplar (kural değişikliği geçmişe de uygulanır; değişmeyecek token'lar yeniden okunmaz), yalnızca değişen satırları
`ballast_app.points_*`'a yazar; haftalık ve sezon sonu anlık görüntüleri, kümeler (aynı blokta aynı yönde işlem,
karşılıklı token işlemi; sahip birleştirir/ayırır/hariç tutar), sezon başına pay ve %1 tavanla tahmini ödeme. Zinciri
yalnızca X görevi taleplerinin imzasını denetlemek için okur (`RPC_URL`, ERC-1271 dahil); X API'si kullanılmaz,
görevler cüzdan imzasıyla beyan edilir. ETH/USD saatte bir kaydedilir (indexer `/prices`, yedek Chainlink). API
`/points/*` botun iç portunda; site `/api/points/*` ile vekil eder, admin rotaları (`/points/admin/*`) yalnızca
sahibin SIWE oturumundan sonra `POINTS_ADMIN_TOKEN` ile. Season 0 testnet'te, Season 1 mainnet'te 8 hafta; dağıtım
kod dışında, hazineden toplu transferle.

**X ile giriş yapanların profili.** Sitede X ile giriş yapan kişi, cüzdanının göründüğü her yerde (profil, işlem ve
sahip listeleri, token listeleri, sıralamalar) X adı ve profil resmiyle görünür; diğer cüzdanlar blok avatar ve
`lib/names.ts` adıyla kalır. Giriş sonrası (ve geri yüklenen oturumda günde bir) tarayıcı Privy erişim token'ını
`POST /api/x/signin`'e yollar (aynı origin, IP başına 10 dk'da 20); site bunu botun iç portuna iletir
(`POST /x/signin`, `src/signin.ts`). Bot token'ı kendisi doğrular (ES256, `iss=privy.io`, `aud=PRIVY_APP_ID`,
süresi geçmemiş; anahtar `PRIVY_VERIFICATION_KEY` ya da uygulamanın JWKS'i, `src/privy-token.ts`), X hesabını
(id, kullanıcı adı, ad, `profile_picture_url`) ve gömülü cüzdanı Privy'nin sunucu API'sinden okur
(`GET /v1/users/:id`); tarayıcının beyanı kullanılmaz. Resim yalnızca `https://pbs.twimg.com/profile_images/...` ise
saklanır (`_400x400`). Satır `ballast_app.x_accounts`'a `signed_in_at` ile yazılır (migration 4: `signed_in_at`,
`profile_image_url`). Sayfalar `components/Identity.tsx` (`Account`, `AddressAvatar`) üzerinden `lib/xProfiles.ts`'in
toplu sorgusunu kullanır: aynı anda çizilen cüzdanlar tek istekte (`GET /api/x/profiles?wallets=...`, en çok 100,
herkese açık, 60 sn önbellek, IP başına 10 dk'da 600) sorulur; yalnızca `signed_in_at` dolu satırlar döner, ücret slotu
için handle'ı aranmış ama kendisi giriş yapmamış cüzdanlar cüzdandan geriye etiketlenmez. Hata olursa cüzdan bugünkü
görünümüyle kalır. Gizlilik metni (`lib/legal.ts`, 5. bölüm) bu bağlantının herkese açık olduğunu söyler.

## SDK (`packages/sdk`)

| Modül | İçerik |
|---|---|
| `constants.ts` | `LaunchConstants` karşılıkları: `PERCENTAGE_SCALE`, `RATE_SCALE`, `MAX_TOTAL_FEE_RATE`, `LAUNCH_SUPPLY`, `TICK_SPACING`, `TOKEN_ADDRESS_SUFFIX`, `BURN_SINK`, `NATIVE_QUOTE`, `MAX_FEE_SLOTS`, `pct()`. |
| `types.ts` | ABI'den türetilen `LaunchParams`, `LaunchBuyParams`, `FeeSlotInput`, `TaxConfiguration`, `TaxPolicy`, `GenesisParams`. |
| `deployments.ts` | `getLaunchpadDeployment(chainId)` (eksik anahtar varsa `undefined` ve tek seferlik uyarı). |
| `fees.ts` | `FeeMath`'in birebir ikizi: `validatePolicy`, `validateTax`, `feeRates`, `antiSnipeSurcharge`, `sideRates`, `exactOutputRestricted`, `specifiedFee`, `unspecifiedFee`, `splitQuoteFee`, `splitCreatorFee`, `previewSwapFee`, `previewTax`. |
| `launchpad.ts` | `resolveLaunchpadNetwork`, `launchPoolKey` / `launchPoolId` / `launchPoolPrice`, `scopedLaunchSalt`, `predictLaunchToken`, `launchTokenGenesis`, `mineCreatorSalt` / `mineCreatorSaltAsync`, `openingMarketCap`, `startTickForMarketCap`, `REFERENCE_TAX_POLICY`, `buildLaunchParams`. |
| `pool.ts` | v4 `PoolKey` / `poolIdOf`, StateView / V4Quoter / PoolManager ABI'leri, ETH/USD gösterim beslemesi. |
| `generated/` | `pnpm --filter @ballast/sdk gen:abis` çıktısı: `launchFactoryAbi`, `launchHookAbi`, `feeEscrowAbi`, `launchTokenAbi`, `launchTokenDeployerAbi`, `dividendAbi`, `dividendDeployerAbi`, `dividendClaimHelperAbi`, `announcementRegistryAbi`, `dojangGateAbi`, `swapRouterAbi`, `launchBuyAdapterAbi`, `poolManagerAbi`, `stateViewAbi`, `v4QuoterAbi` ve deploy JSON'ları. |

## Web (`apps/web`)

- Next.js 16, wagmi 2 + RainbowKit, TanStack Query, Tailwind 4, lightweight-charts. GIWA Flashblocks RPC'si.
- Lansman (`/launch`): ad, sembol, logo (Pinata), meta veri, alım/satım vergisi ve dört pay, ücret slotları,
  dividend eşiği, anti-snipe, `metadataEditable`, isteğe bağlı ilk alım. Önizleme SDK `previewTax` ile; tuz
  tarayıcıda madenlenir; `configVersion` gönderimden hemen önce okunur.
- Token sayfası (`/token/[adres]`): fiyat ve grafik (indexer mumları), işlemler, holder'lar, ücretler, duyurular;
  swap kutusu `SwapRouter` üzerinden (teklif V4Quoter'dan, ücret SDK ile; anti-snipe penceresinde yalnızca
  exact-input).
- Talepler: profil ve token sayfalarında escrow bakiyesi (`FeeEscrow.claimFor`), dividend'ler
  (`DividendClaimHelper.claimDividends`); creator için hak devri, ücret alıcısı, slotlar, meta veri ve duyuru.
- `/profile/[adres]`: holdings ve PnL, değer grafiği, lansmanlar, escrow ve dividend bakiyeleri, aktivite; PnL
  paylaşım kartı `/share/pnl/...`.
- `/airdrop`: puan programı (havuz ve sezonlar, adres sorgusu, sıralama, market cap seviyeleri, canlı puan akışı, iki
  X görevi, kurallar ve sürümü; EN/KO), veri botun `/points` API'sinden `/api/points/*` üzerinden. Token sayfası
  token'ın ulaştığı en yüksek seviyeyi gösterir (`components/token/LevelBadge.tsx`; token kartlarında henüz yok, toplu
  bir API gerekir).
- `/analytics`, `/support`, `/terms`, `/privacy`, `/disclosures`, `/roadmap`; dokümanlar `/docs` (Protocol),
  `/docs/integration`, `/docs/security` (İngilizce; `components/docs/DocsShell.tsx`).
- `/admin` (yalnızca factory sahibi, imzalı oturum): durum, vergi politikası, quote'lar ve tick'ler (satır başına
  kayıt, decimals, tick, canlı USD fiyatı (ETH/USD ya da indexer), hedefe göre açılış market cap'i, revizyon; çok
  satırlı `batchRegisterQuotes`, işaretlenenler için tek onaylı `batchUnregisterQuotes`, seçili ya da bütün quote'lar
  için canlı fiyattan tek `batchSetQuoteStartTicks`), lansman anahtarı, DojangGate, geri bildirimler, Airdrop kartı
  (en hızlı kazananlar, kümeler, hariç tutulanlar, X talepleri, anlık görüntüler ve CSV, kurallar, kampanya gönderisi,
  sezonlar, çalıştırmalar; her değişiklik onay ve gerekçe ister).
- `/api/feedback`: geri bildirim (POST herkese açık, okuma/işaretleme yalnızca sahibin cüzdan imzasıyla); Postgres'te
  `ballast_app.feedback` (`DATABASE_URL`), 180 günden eski mesajlar silinir. `/api/upload`: Pinata'ya görsel.
- Sunucuda ilk veri: ana sayfa, token ve profil sayfalarının ilk verisi indexer'dan sunucuda çekilir.
- Görünüm (DESIGN.md): tek vurgu rengi (lavanta), Geist, akışkan tam genişlik yerleşim. Kontroller coss ui
  (`components/ui/*`, shadcn CLI ile kurulur) üstünde `components/ui.tsx` kiti; token kartı `components/TokenTile.tsx`
  her yerde aynı; analitik `components/analytics/` bento'su (saf SVG). React Bits'ten portlanan parçalar
  `components/fx/` altında: ana sayfa açılışı Morph Slider + Tech Text (`components/Hero.tsx`), launch açılışı Flux
  Lines (`components/FxHeader.tsx`), segmentler Rubber Segment, anahtarlar Squish Switch (kit üzerinden).

## Zincir okuma ve önbellek

Hedef: 1.000+ eşzamanlı ziyaretçi, en az RPC. Kim zinciri okur:

- **Tarayıcı herkese açık veriyi RPC'den okumaz.** Listeler, token sayfası, işlemler, mumlar, holder'lar, istatistikler
  indexer API'sinden gelir. RPC'ye yalnızca **bağlı bir cüzdan** gider ve yalnızca kendisi için: kendi bakiyeleri,
  escrow/dividend alacakları ve işlem yaptığı havuzun anlık fiyatı (`usePoolLive`, bağlıyken 2 sn). Bağlı olmayan
  ziyaretçi 0 RPC isteği yapar. Tarayıcının RPC'si herkese açık uçlardır (`NEXT_PUBLIC_RPC_URL`, sırada
  `NEXT_PUBLIC_RPC_FALLBACKS`); `NEXT_PUBLIC_*` her ziyaretçiye gittiği için ücretli anahtar buraya konmaz.
- **Indexer sürekli tüketicidir** (her blok, gece gündüz). RPC değişkeni sıralı bir listedir
  (`GIWA_SEPOLIA_RPC_URL` / `GIWA_RPC_URL`, virgüllü; viem `fallback`, sıralama yok): sıradaki uç yalnızca öncekinin
  hata verdiği istekte kullanılır. Sahip kararı (2026-11-29): her yerde ücretli uç önde, herkese açık arkada (önceki
  öneri indexer için tersiydi; sıra yalnızca ayardır). Testnet'te Nodit denemesi (~2026-12-29'a kadar): planı
  `eth_getLogs`'u ~10 blokla sınırlar, daha geniş bir aralık herkese açık uca düşer. Zincir başı `POLL_MS` (500 ms) aralıkla sorulur, istekler `RPC_MAX_RPS` ile
  sınırlıdır (sabit durumda saniyede ~2–3 istek: her yoklama bir `eth_getBlockByNumber`, yeni blok en çok bir
  `eth_getLogs`; 2 sn aralığa göre saniyede ~1 fazla). ETH/USD (Ethereum mainnet Chainlink) dakikada bir burada okunur (`/prices`).
- **xbot** (bot, monitör, puan işi) `RPC_URL`'i kullanır, aynı sıralı liste biçiminde (monitör için ayrıca
  `MONITOR_RPC_URL`). Monitör dakikada ~7 çağrı yapar (10 bloklu aralık, ~10.000/gün); puan işi zinciri yalnızca X
  görevi talebinin imzası için okur. **Keeper** `KEEPER_RPC_URL`'i kullanır: tek adres, liste değil. Ücretli uç
  yalnızca sunucu servislerine verilir, anahtarı yalnızca Coolify'da. Maliyet: MAINNET.md §8.

**API önbelleği** (`apps/indexer/src/api/index.ts`). Yol başına TTL (`ttlFor`): `/prices` 60 sn; `/lag`, `/policy`,
`/quotes`, `/tokens/count`, `/stats/leaders` 10 sn; `/stats/series`, `…/holders`, `…/announcements`, `…/fees`,
`…/value` 5 sn; `/stats`, `/tokens` 3 sn; tek token, işlemleri, mumları, son işlemler, hesap 2 sn. Site her şeyi en
fazla bu sıklıkta yoklar (canlı akış açıkken olayla tazeler, aşağıda "Canlı güncelleme"). Bir canlı olay
bu önbellekten etkilediği girdileri TTL'yi beklemeden atar. Önbellek anahtarı isteğin kanonik biçimidir (yalnızca bir yolun okuduğu sorgu parametreleri,
her birinin ilk değeri, sabit sırada; adresler küçük harf), eşzamanlı aynı istekler tek sorguyu paylaşır, girdi (5.000)
ve bayt (48 MB) sınırlı LRU'dur. 200 cevaplar `cache-control: public, max-age=N, s-maxage=N, stale-while-revalidate=5N, stale-if-error=60`
ve zayıf `ETag` taşır (`If-None-Match` → 304); hatalar `no-store`. CORS her zaman `*` (Ponder'ın sarmalayıcısı),
`Vary: Origin` yok: bir CDN kopyası her kökene verilebilir. IP başına sınır (`RATE_LIMIT_PER_MIN`, 1200/dk;
istemci `clientAddress` ile: Cloudflare'den gelen istekte `cf-connecting-ip`, doğrudan gelende bağlanan adres) yalnızca önbellekte olmayan, yani veritabanına giden isteklere uygulanır: önbellekten bir cevap bir
429 kadar ucuzdur, onu sınırlamak yalnızca aynı adresi paylaşanları (operatör NAT'ı, ofis) reddederdi. Sıkıştırma
origin'de yok: Cloudflare ziyaretçiye sıkıştırır.

**Canlı güncelleme** (`apps/indexer/src/api/live.ts`, `apps/web/lib/live.ts`). Site sayıları yoklayarak değil
olayla tazeler:

- İşlem başına tek bir yoklayıcı veritabanına ~300 ms'de bir tek sorgu atar (`LIVE_TICK_MS`), bağlı istemci sayısından
  bağımsız. Sorgu Ponder'ın `_ponder_checkpoint`'ini okur (bloğun satırlarıyla aynı transaction'da yazılır); kontrol
  noktası yerinde duruyorsa alt sorgular hiç çalışmaz. Kıpırdadıysa önceki bloğun zamanından beri değişen satırlar
  okunur: `trade` (`timestamp` indeksi), `token.launchedAt` (indeksli), `escrow_credit.lastClaimAt`, `announcement`.
  Yalnızca veritabanına dayanır; API `ponder serve` ile views şemasında çalışsa da aynıdır.
- Bir şey değiştiyse herkese tek bir olay gider (`event: change`): `{ b, t, tokens[≤50], accounts[≤100], trades,
  launches, claims, ann, more, reorg }`. `accounts` = işlem yapanlar, işlem gören token'ların creator ücret alıcıları,
  lansman yapanlar, talep edenler. Liste sınırı aşılırsa `more`, kontrol noktası geri giderse `reorg` (her şey
  tazelenir). Bağlanınca `event: hello` `{ b, t, c }` (son indekslenen blok ve son değişikliğin bloğu), 15 sn'de bir
  yorum satırı (Cloudflare 100 sn sessiz akışı keser). Boş blok olay üretmez.
- Sınırlar: toplam `LIVE_MAX_CLIENTS` (2.000), istemci adresi başına `LIVE_MAX_PER_IP` (8; `clientAddress`); aşınca
  `503` + `retry-after`. Akış açmak IP başına sınırdan bir istek sayılır. Okumayan istemci (kuyruğu 64 parçayı aşan)
  düşürülür. Başlıklar: `text/event-stream`, `cache-control: no-store, no-transform`, `x-accel-buffering: no`.
- Olay geldiğinde API kendi bellek önbelleğinden etkilenen cevapları hemen atar (listeler, `/stats`, `/trades/recent`,
  olaydaki token'ların ve hesapların yolları; `/stats/leaders` ve `/stats/series` TTL'lerini korur), olaydan önce başlamış
  bir sorgunun sonucu saklanmaz.
- CDN tazeliği kısa TTL'le değil önbellek anahtarıyla: site canlı yollara (`/stats`, `/tokens…`, `/trades…`,
  `/accounts…`) son değişikliğin bloğunu ekler (`?b=<blok>`). Aynı olayı alan her ziyaretçi aynı URL'yi ister, yani tek
  bir taze CDN kopyasını paylaşır; sonraki değişiklik yeni bir anahtardır. Anahtar sayısı değişen blok sayısıyla
  sınırlıdır; indexer `b`'yi okumaz (kendi önbellek anahtarına da girmez). Kısa `s-maxage` + `stale-while-revalidate`
  seçilmedi: Cloudflare süresi geçmiş kopyayı önce verip arkada tazeler, olaydan sonraki ilk okuma yine eski olurdu;
  üstelik bütün trafiğin origin yükünü sürekli artırırdı. Önbelleğe girebilen her cevapta `stale-if-error=60`: deploy
  sırasında birkaç saniyelik 502'yi Cloudflare son kopyayla karşılar.
- Tarayıcı: sekme başına bir `EventSource` (`components/Providers.tsx` → `startLive`). Olay → react-query: her değişiklikte
  listeler/`/stats`/son işlemler (türüne göre), olaydaki token'lar için token, işlemler, mumlar, holder'lar, ücretler,
  duyurular; olaydaki hesaplar için profil ve değer grafiği; liderler ve seriler en fazla 10 sn'de bir. Yalnızca ekrandaki
  sorgular yeniden çekilir. Kopunca 1→30 sn üstel bekleme ile yeniden bağlanır ve bağlanınca ekrandakini tazeler; sekme
  30 sn gizli kalırsa akış kapanır, görünür olunca açılıp tazelenir. Akış açıkken yoklama 60 sn'lik güvenlik ağına
  iner (olayın adlandırmadığı değişiklikler: düz transfer, meta veri, ücret slotu); akış kapalıyken kancalar eskisi gibi
  3–30 sn'de yoklar. İşlem yapan cüzdanın kendi görünümü makbuzla anında güncellenir (`TxButton`, bekleyen işlemler).
- Sahip için Cloudflare: `/live` önbelleğe alınmamalı (kural "origin'in cache-control'üne uy" ise `no-store` yeter;
  "Ignore cache-control"/sabit Edge TTL ise `/live` kuraldan hariç tutulmalı). Akış sıkıştırılmamalı ve
  arabelleğe alınmamalı (`no-transform`, `x-accel-buffering: no`); canlıda `curl -N https://<api>/live` ile `hello` hemen,
  `: hb` 15 sn'de bir gelmeli (Traefik ya da Cloudflare arabelleğe alıyorsa ilk satır gecikir).

**Sunucu tarafı ilk veri** (`apps/web/lib/server/prefetch.ts`): sayfaların ilk verisi sunucuda indexer'dan çekilir,
yol başına 2 sn paylaşılır ve eşzamanlı istekler birleşir; compose'ta `INDEXER_INTERNAL_URL=http://api:42069`
olduğundan bu okuma Cloudflare'e çıkmadan compose ağından gider.

**CDN'in yapması gereken** (sahip, `deploy/coolify/README.md`): `api.ballast.exchange` için Cache Rule ("eligible for
cache", origin TTL'ine uy; 2026-11-26'dan beri açık, `cf-cache-status: HIT`/`REVALIDATED`). Sunucunun 80/443'ü
herkese açık kalır (firewall Bootr'la ortak): doğrudan IP'ye gelen istek önbelleği atlar, ama başlık uydurarak IP
başına sınırı aşamaz ve Ponder'ın iç uçlarına ulaşamaz (`deploy/coolify/README.md` "Güvenlik adımları").

**Ölçüm (2026-11-26).** Yerel indexer (PGlite gömülü veritabanı, GIWA Sepolia, `ponder start`, CDN'siz), bağımlılıksız
bir Node betiği (keep-alive, her ziyaretçi ayrı `cf-connecting-ip`), sitenin gerçek yoklama aralıklarıyla: ana sayfa
ziyaretçisi dakikada ~63 istek (liste ve BALLAST 5 sn, `/stats` 10 sn, `/tokens/count` 15 sn, `/policy` ve `/quotes`
30 sn, `/prices` 60 sn, alt şeritteki son işlemler 3 sn, `/lag` 15 sn), token sayfası ziyaretçisi ~99 (token, işlemler,
mumlar 3 sn; holder'lar ve duyurular 10 sn; şeritler); yarı yarıya, token seçimi az sayıda popüler token'a yığılı;
her koşu 60 sn. Makine: geliştirici Mac'i (Apple Silicon), yük üreticisi aynı makinede.

| Ziyaretçi | İstek/sn | Hata | p50 / p95 / p99 / en çok (ms) | İşlemci (indexer süreci) | Veritabanına giden |
|---|---|---|---|---|---|
| 1.000 | 1.354 (81.251 istek) | 0 | 0,1 / 0,6 / 4,4 / 2.188 | 62 sn'de 6,1 sn işlemci zamanı (tek çekirdeğin ~%10'u) | 793 / 60 sn (~13/sn, isteklerin %1'i) |
| 3.000 | 4.019 (241.522 istek) | 0 | 0,3 / 1,9 / 6,9 / 1.387 | 62 sn'de 16,8 sn (~%27) | 801 / 60 sn |

Veritabanına giden istek sayısı ziyaretçi sayısından bağımsızdır (URL başına TTL'de bir). En uzun cevaplar (1–2 sn)
PGlite'ın süreç içinde çalışan sorgularından gelir; sunucuda veritabanı ayrı süreçtir (Postgres). Bellek bu ölçümde
ayrılamaz: süreç RSS'i 320–610 MB'dı ama gömülü veritabanını da içerir. API'nin kendi eklediği bellek sınırlıdır
(önbellek ≤ 48 MB, IP tablosu ≤ 100.000 girdi). Aynı ölçümde tek IP'den 1.400 farklı URL ile önbelleği delmeye çalışan
istemci 1.200'den sonra 429 aldı; tek IP'den aynı önbellekli URL'ye 5.000 istek 5.000 × 200 döndü.

Sonuç: CDN kuralı olmadan da origin 1.000 ziyaretçiyi (~1.350 istek/sn) taşır: sunucunun paylaşımlı vCPU'su bu Mac'in
bir çekirdeğinden 2–3 kat yavaş varsayılsa bile indexer bir vCPU'nun ~%20–30'unu kullanır; veritabanına saniyede ~13
sorgu gider. Sınır tek Node olay döngüsüdür (indeksleme de aynı süreçte). CDN kuralı açılınca origin'e gelen istek
ziyaretçi sayısından bağımsız olur: URL ve Cloudflare veri merkezi başına TTL'de bir (bugünkü karışımda saniyede
onlarca); ziyaretçi sayısı origin'in değil Cloudflare'in yüküdür. Ölçülmeyenler: web SSR yükü, gerçek sunucu, tarayıcıda
dakika başına istek sayısının yeniden ölçümü.

## Servisler ve sunucu

Dört imaj vardır: `indexer`, `web`, `xbot` ve `keeper` (+ projenin Postgres'i). `xbot` konteyneri botun yanında
salt okunur monitörü ve airdrop puan işini de çalıştırır (ayrı konteyner yok, 192 MB). Indexer imajı sunucuda üç
konteynerde çalışır: herkese açık `api` (`ponder serve`, `ballast_live` views şeması) ve iki indexer yuvası
`indexer-blue` / `indexer-green` (biri indeksler, öteki boşta bekler). Keeper (`apps/keeper`, açılış
fiyatı güncelleyicisi, `priceUpdater` yetkisiyle yalnızca `setQuoteStartTick` / `batchSetQuoteStartTicks`; bütün
kayıtlı quote'ları indexer'ın `/quotes`'undan bulur, `INDEXER_URL` ile) compose'ta `keeper` profilinin
arkasındadır ve `COMPOSE_PROFILES=keeper` olmadan başlamaz; veritabanı ve portu yoktur. Publisher ve cron imajı yoktur.
Aynı compose dosyası iki ağı da çalıştırır (`LAUNCHPAD_NETWORK` ve ilgili değişkenler); web imajı ise derlendiği ağa
bağlıdır (Actions değişkenleri). Değişkenler ve mainnet sırası: `deploy/coolify/README.md`.

Sunucu: paylaşımlı Hetzner sunucusunda tek bir Coolify "Docker Compose" kaynağı
(`deploy/coolify/docker-compose.yml`); imajlar GitHub Actions'ta derlenip GHCR'ye itilir
(`.github/workflows/images.yml`: `ghcr.io/dnebayis/ballast-indexer`, `-web`, `-xbot`, `-keeper`; etiketler `main`, `sha-<commit>`,
`src-<kaynak hash>`, indexer için ayrıca `idx-<indexing id>`); `main`'e push → `ci` (apps; kontratlar ayrı `contracts`
iş akışında, forge çıktısı önbellekli) ile `images` yan yana (değişen servis derlenir, değişmeyen `src-` imajına yeniden
etiketlenir) → `ci` geçince `main` etiketi → `deploy/coolify/rollout.sh` Coolify API'siyle konteynerleri tek tek
yeniler (Postgres'e dokunmaz): önce Coolify'daki compose kopyasını depodakiyle eşitler (team-admin token ister; yoksa
uyarıyla eski kopyayla sürer), indexing id değiştiyse önce yuva değişimi (yeni yuva yetişip views'ı devralana kadar en
çok bir saat beklenir, sonra eski yuva kapanır), sonra yalnızca imajı değişen `api`, `web`, `xbot`, `keeper` → canlı
API'nin ve sitenin beklenen kaynağı bildirmesi (`/lag` → `source`, `slot`, `indexing`; `/api/build` → `source`). Alan adları Cloudflare üzerinden
(`ballast.exchange`, `www`, `api`). Kurulum: `deploy/coolify/README.md`.
