# ballast

GIWA üzerinde bir token launchpad'i. Her token lansman işleminde doğrudan kilitli likiditeli kendi havuzunda
başlar; her işlem creator'ın lansmanda seçtiği vergiyi öder ve vergi zincir üstünde creator, holder'lar, yakım,
isteğe bağlı bir entegratör ve protokol arasında bölünür.

- **Lansman:** Sabit arz (1 milyar token), tamamı havuzun hook'una basılır ve açılış fiyatından itibaren tek taraflı
  tek bir pozisyon olarak yerleştirilir. Curve ve graduation yoktur; likiditeyi kimse çekemez. Token adresi `0xcccc`
  ile biter (tuz tarayıcıda bulunur). Lansman ücreti 0,0005 ETH'dir (hazineye).
- **Vergi:** Alım ve satım için ayrı, %1–%10, lansmanda donar. Protokol verginin %10'unu alır (hacmin en az %0,2'si, en
  fazla %1'i); kalan creator'ın seçtiği paylara gider: en fazla 7 creator ücret slotu, token cinsinden yakım,
  holder dividend'leri, entegratör.
- **Açılış koruması:** İsteğe bağlı; toplam ücret %99'dan başlar, 20 saniyede normal vergiye iner (fark protokole).
  Creator'ın lansmanla aynı işlemdeki ilk alımı muaftır. Ballast'ın router'ıyla alan Dojang doğrulamalı (Upbit KYC)
  cüzdanların yalnızca normal vergiyi ödediği muafiyet bugün sahip kararıyla kapalıdır (2026-11-26: DojangGate'in
  router'ı ayarsız); sahip `setSwapRouter(<SwapRouter>)` ile geri açabilir (docs/LAUNCHPAD.md §7).
- **Dividend'ler:** Holder payları her transferde güncellenir; ödül quote varlığında (ETH lansmanlarında WETH, çekerken
  ETH'ye açılır), istenildiği zaman, birden çok token tek işlemde çekilir.
- **Ödemeler:** Bütün ücretler tek bir escrow'da birikir; herkes bir ödemeyi tetikleyebilir, para her zaman alıcıya
  gider.
- **X hesabına ücret:** Bir ücret slotunun alıcısı bir X hesabı olabilir (`@handle`): ücret o hesabın kalıcı kimliğine
  bağlı cüzdanda birikir, hesabın sahibi X ile girip kendi gas'ıyla çeker.
- **Creator hakları:** Devredilebilir; ücret alıcısı değiştirilebilir; creator lansmanda seçtiyse ad, sembol ve meta
  veri düzenlenebilir; token başına duyurular.
- **BALLAST:** Platform tokenı; ilk lansman (genesis). Vergisi hazineye gider; hazine aynı zamanda protokol ücret
  alıcısıdır. Token'lar ETH ile eşleşir; BALLAST piyasası oluşunca ikinci quote olur.

Kontratlar MIT lisanslıdır; router, ilk alım adaptörü ve Dojang kapısı
bizim. Kararlar: [docs/LAUNCHPAD.md](docs/LAUNCHPAD.md) · Mimari: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
Yol haritası: [docs/ROADMAP.md](docs/ROADMAP.md) · Mainnet: [docs/MAINNET.md](docs/MAINNET.md) · Tasarım:
[docs/DESIGN.md](docs/DESIGN.md)

Floors ürünü (Ballast Floors, KEEL, STRIP) `floor-product-v1` etiketinde durur.

> ⚠️ Yalnızca GIWA Sepolia testnet'inde. v2 kontratlarının denetimi henüz yapılmadı; mainnet öncesi şarttır.

## Repo

```
contracts/        Foundry. src/launchpad/ (LaunchFactory, LaunchHook, FeeEscrow, LaunchToken(+Deployer), Dividend
                  (+Deployer, ClaimHelper), LaunchValidation, LaunchOperations, AnnouncementRegistry, DojangGate),
                  src/launchpad/periphery/ (SwapRouter, LaunchBuyAdapter), script/ (DeployLaunchpad, LaunchDeployLib,
                  dojang-integration.patch), deployments/launchpad/<chainId>.json
packages/sdk/     ABI'ler (üretilir), adresler, ücret matematiği, tuz madenciliği, havuz anahtarları, LaunchParams
apps/indexer/     Ponder indexer + REST API (PostgreSQL): lansmanlar, işlemler, mumlar, holder'lar, escrow, dividend'ler
apps/web/         Next.js sitesi: liste, lansman, token, profil, analitik (bento), dokümanlar, destek, admin.
                  components/ui/ coss ui kaynakları (shadcn CLI, @coss registry), components/ui.tsx sitenin kiti
apps/xbot/        X lansman botu: etiketli gönderiden token (Privy cüzdanı, Haiku ayrıştırma, şablon yanıt); aynı
                  süreçte salt okunur monitör (src/monitor) ve airdrop puan işi + /points API'si (src/points)
apps/keeper/      Açılış fiyatı güncelleyicisi (priceUpdater; günde bir 00:00 UTC)
deploy/coolify/   Sunucu: Coolify compose dosyası ve kurulum notları
scripts/          Deploy betikleri (testnet, mainnet), indexer yuva giriş betiği ve indexing kimliği
brand/            X görselleri ve üretim script'leri; brand/site/ sahne görsellerinin ana kopyaları (commit edilmez)
docs/             Kararlar, mimari, yol haritası, tasarım, mainnet hazırlığı
```

## Gereksinimler

Node ≥ 22, pnpm 10, Foundry.

## Kurulum ve testler

```bash
pnpm install
```

```bash
pnpm contracts:test
```

```bash
pnpm --filter @ballast/sdk test
```

```bash
pnpm typecheck
```

## Yerel geliştirme (GIWA Sepolia fork'u)

```bash
anvil --fork-url https://sepolia-rpc.giwa.io --port 8546 --chain-id 91342 --block-time 1
```

Fork'a deploy (anvil'in herkese açık varsayılan anahtarlarını GIWA fork'unda kullanmayın; bazıları testnet'te EIP-7702
ile başka kontratlara bağlanmış. Yeni bir anahtar oluşturup `anvil_setBalance` ile fonlayın). Fork GIWA Sepolia'nın
chainId'sini taşıdığı için betik `POOL_MANAGER`/`STATE_VIEW`/`QUOTER` verilmezse kendi Uniswap v4'ünü kurar ve GIWA
Sepolia Dojang'ını kullanır; testnet'teki kendi v4 kurulumumuzu kullanmak için üçünü verin:

```bash
cd contracts && TREASURY_ADDRESS=0x... POOL_MANAGER=0xc1A171a22F5Ad75F6251F0d4E6abe281EfdF3216 STATE_VIEW=0xb4DF17162463aF6BBABf2F6d67E15A6aaeEE8BeE QUOTER=0x22F288b01b55089a4d81ccdCD8A410FDb726ec85 forge script script/DeployLaunchpad.s.sol:DeployLaunchpad --rpc-url http://127.0.0.1:8546 --private-key <anahtar> --broadcast
```

Betiğin diğer değişkenleri: `ADMIN_ADDRESS` (varsayılan deployer), `PRICE_UPDATER_ADDRESS`, `ETH_USD` (testnet
varsayılanı 3000) ve `OPENING_MCAP_USD` (varsayılan 5000) açılış tick'i için, `DOJANG` + `DOJANG_ATTESTERS`,
`BALLAST_LOGO`, `BALLAST_CONTRACT_URI`, `LAUNCH_ENABLED`. Hook ve factory DojangGate'e
`script/dojang-integration.patch` ile bağlanır (kaynakta uygulanmış; betik bağlanamazsa uyarır).

```bash
pnpm --filter @ballast/sdk gen:abis
```

```bash
cd apps/indexer && GIWA_SEPOLIA_RPC_URL=http://127.0.0.1:8546 pnpm dev
```

```bash
pnpm --filter @ballast/web dev
```

`apps/web/.env.local`: `NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8546`, `NEXT_PUBLIC_INDEXER_URL=http://localhost:42069`,
`PINATA_JWT=...` (yalnızca sunucu tarafı; görsel yükleme için).

## Mainnet

GIWA mainnet canlı değil; site ve indexer testnet'te çalışır. Mainnet açıldığında yapılacaklar ve önceden bitmesi
gerekenler: [docs/MAINNET.md](docs/MAINNET.md).

## Testnet deploy (GIWA Sepolia)

```bash
bash scripts/deploy-launchpad.sh
```

`.env`'deki deployer ile launchpad'i, router'ı, ilk alım adaptörünü, DojangGate'i ve BALLAST'ı (genesis) kurar ve
SDK'yı yeniden üretir. GIWA'da resmi bir Uniswap v4 kurulumu yok; betik testnet'te daha önce kurduğumuz v4'ü
(PoolManager, StateView, V4Quoter; PoolManager'ın sahibi admin) kullanır, `POOL_MANAGER=""` ile yenisini kurar. `ADMIN_ADDRESS` deployer değilse factory sahipliği beklemede kalır: admin
`acceptOwnership()` çağırır. Yeni adresler commit edilip push'lanınca imajlar CI'da yeniden derlenir ve sunucuya gider
(aşağıda). Web adresleri imaja derlemede gömer; her adres değişikliğinden sonra yeni imaj gerekir.

### Sunucu (Hetzner, Coolify)

Üretim, Coolify ile yönetilen paylaşımlı bir Hetzner sunucusunda tek bir "Docker Compose" kaynağı olarak çalışır:
`deploy/coolify/docker-compose.yml` (kurulum adımları, alan adları ve değişkenler: `deploy/coolify/README.md`).
İmajlar GitHub Actions'ta derlenip GHCR'ye itilir (`.github/workflows/images.yml`; `ghcr.io/dnebayis/ballast-indexer`,
`-web`, `-xbot` ve `-keeper`; etiketler `main`, `sha-<commit>` ve `src-<hash>`); sunucuda hiçbir şey derlenmez. Aynı
compose dosyası iki ağı da çalıştırır; ağı Coolify değişkenleri seçer (hiçbiri yoksa GIWA Sepolia), web imajı ise
Actions değişkenlerinin söylediği ağ için derlenir. Mainnet günü sırası ve bütün değişkenler: `deploy/coolify/README.md`. Yayın tek zincirdir
ve elle adım içermez: `main`'e push (yalnızca sunucuda çalışan bir şey ya da compose dosyası değiştiyse) → `ci` ve
`images` yan yana çalışır (kontrat testleri ayrı `contracts` iş akışında; her servisin imajı kaynak hash'iyle
etiketlenir, `src-<hash>`; değişmeyen servis yeniden derlenmez; web runner'da derlenir, imajı yalnızca çıktıyı taşır)
→ `ci` aynı commit için geçince imajlar `main` olur → `deploy/coolify/rollout.sh` Coolify API'siyle önce compose
kopyasını depodakiyle eşitler, sonra konteynerleri tek tek yeniler (indexing id değiştiyse önce mavi/yeşil yuva
değişimi) → canlı API'nin ve sitenin beklenen kaynağı bildirmesi (`/lag` ve `/api/build` → `source`) beklenir. `ci`'si
kırmızı bir commit `main` olmaz.

| Servis | Ne | Bellek sınırı | Değişkenler |
|---|---|---|---|
| `postgres` | Projenin kendi Postgres'i (17) | 384 MB | `POSTGRES_PASSWORD` |
| `api` | Herkese açık REST API (`ponder serve`, `ballast_live` views şeması; `api.ballast.exchange`) | 256 MB | `DATABASE_URL`, `PONDER_CHAIN` (← `LAUNCHPAD_NETWORK`), `GIWA_CHAIN_ID`, `RATE_LIMIT_PER_MIN` (1200), `QUOTE_PRICES`, `PORT`; CORS her zaman `*` |
| `indexer-blue`, `indexer-green` | Ponder indexer yuvaları (biri indeksler, öteki boşta; aynı imaj) | 448 MB (her biri) | `DATABASE_URL`, `PONDER_CHAIN`, `GIWA_CHAIN_ID`, `GIWA_SEPOLIA_RPC_URL` / `GIWA_RPC_URL` (virgüllü sıralı liste; sahip kararı 2026-11-29: ücretli önde, herkese açık arkada), `POLL_MS` (500), `RPC_MAX_RPS` (20), `QUOTE_PRICES`; `INDEXER_<YUVA>_TAG` / `_ON`'u CI yazar |
| `web` | Next.js sitesi (`ballast.exchange`) | 384 MB | `DATABASE_URL` (geri bildirim), `PINATA_JWT`, `INDEXER_INTERNAL_URL` (`http://api:42069`), `XBOT_URL`, `XBOT_INTERNAL_TOKEN`, `ADMIN_SESSION_SECRET`, `POINTS_ADMIN_TOKEN`, `PORT`; `NEXT_PUBLIC_*` değerleri imaja derlemede gömülür (Actions "Variables"; `NEXT_PUBLIC_RPC_FALLBACKS`, `NEXT_PUBLIC_L1_RPC_URL`, `NEXT_PUBLIC_PRIVY_APP_ID`, `NEXT_PUBLIC_X_BOT_HANDLE`, `NEXT_PUBLIC_AUDIT_REPORT_URL` dahil) |
| `xbot` | X lansman botu (`apps/xbot`) + salt okunur monitör (`src/monitor`) + airdrop puan işi ve `/points` API'si (`src/points`); monitör ve puan işi `XBOT_ENABLED`'dan bağımsız çalışır | 192 MB | `DATABASE_URL`, `X_CONSUMER_KEY/SECRET`, `X_ACCESS_TOKEN/SECRET`, `ANTHROPIC_API_KEY`, `PRIVY_APP_ID/SECRET`, `PINATA_JWT`, `XBOT_PRIVATE_KEY`, `XBOT_ENABLED` (varsayılan 0), `XBOT_DRY_RUN`, `LAUNCHPAD_NETWORK`, `CHAIN_ID`, `EXPLORER_URL`, `RPC_URL` (virgüllü sıralı liste, ücretli önde), `SITE_URL`, `XBOT_MAX_*`, `XBOT_GAS_GIFT_WEI`, `XBOT_DAILY_BUDGET_WEI` (0,1 ETH), `XBOT_MIN_BALANCE_WEI` (0,0015 ETH), `XBOT_INTERNAL_TOKEN`, `XRESOLVE_MAX_*`, `INDEXER_URL` (compose ağı); `ALERT_WEBHOOK_URL`, `MONITOR_*`; `POINTS_*` |
| `keeper` | Açılış fiyatı güncelleyicisi (`apps/keeper`; `keeper` profiliyle, `COMPOSE_PROFILES=keeper`; günde bir 00:00 UTC'de bütün quote'ları hedefe taşır) | 128 MB | `KEEPER_PRIVATE_KEY` (yoksa boşta bekler), `KEEPER_DRY_RUN` (varsayılan 1), `RPC_URL` (← `KEEPER_RPC_URL`, tek adres), `LAUNCHPAD_NETWORK`, `CHAIN_ID`, `EXPLORER_URL`, `KEEPER_*`, `L1_RPC_URLS`, `ALERT_WEBHOOK_URL` |

RPC ve önbellek: tarayıcılar yalnızca herkese açık RPC'ye ve yalnızca bağlı cüzdanın kendi verisi için bağlanır
(bağlı olmayan ziyaretçi 0 RPC); herkese açık veri API'den gelir, API Cloudflare kenarında önbellektedir (Cache Rule,
origin'in TTL'i). Ücretli RPC yalnızca sunucu servislerinde, sıralı listelerin başında; anahtarı yalnızca Coolify'da.
Ayrıntı: `docs/ARCHITECTURE.md` "Zincir okuma ve önbellek", `docs/MAINNET.md` §8.

Zincire yazan iki servis vardır, ikisi de az bakiyeli ayrı cüzdanlarla: X botu (`XBOT_PRIVATE_KEY`: lansman ücreti,
yeni cüzdana küçük bir gas hediyesi ve ücret itme; günlük harcama sınırı ve asgari bakiye duraklaması var) ve keeper
(`KEEPER_PRIVATE_KEY`: yalnızca `priceUpdater` olarak açılış tick'i). Sahip ve hazine anahtarları sunucuda durmaz
(mainnet'te yeni tek imzalı cüzdanlar, sahip anahtarı mümkünse donanım cüzdanında; docs/LAUNCHPAD.md §6). Alan adları Cloudflare üzerinden gelir;
`ballast.exchange`, `www` ve `api` turuncu bulutla sunucuya işaret eder, sertifikayı Coolify'ın proxy'si alır.

### Veritabanı düzeni

Postgres'te üç tür şema vardır: Ponder'ın paylaşılan RPC önbelleği (`ponder_sync`; kurulumlar arasında ortak, silinmez),
her indexer yuvasının kendi indeksi (`ballast_<yuva>_<indexing id>`; indekslemeyi değiştiren bir dosya değişince boştaki
yuva başlangıç bloğundan yeniden indeksler, web ya da bot değişince canlı yuva kaldığı yerden sürer) ve uygulama
tabloları (`ballast_app.feedback`, botun `ballast_app.x_launches`, `ballast_app.xbot_state` (monitörün imleci de
burada, `monitor:<chainId>`), X hesabı-cüzdan eşleşmeleri `ballast_app.x_accounts` ve airdrop puanları
`ballast_app.points_*`). İndeks tabloları: `pool`, `token`,
`token_metadata`, `trade`, `position`, `candle`, `holder`, `escrow_credit`, `escrow_balance`, `fee_slot`, `dividend`,
`dividend_holder`, `announcement`, `quote_asset`, `policy`, `protocol`, `stat_bucket`, `bucket_trader`, `trader`,
`protocol_account`. API her zaman `ballast_live` views şemasını okur; indexer yuvaları (mavi/yeşil) kendi şemalarına
yazar ve hazır olan views'i tek işlemde kendine çevirir. Eski şemaları yuva açılırken `scripts/indexer-entry.mjs`
temizler: kendi şeması, `ballast_live`'ın gösterdiği şema, çalışan bir kurulumunki ve geri dönüş için en yeni bitmiş
bir şema kalır (deploy/coolify/README.md). `ponder db prune` elle çalıştırılmaz: canlı yuva o an kapalıysa canlı şemayı
da düşürür.
Geri bildirim tablosunda 180 günden eski mesajlar silinir (`FEEDBACK_RETENTION_DAYS`, `apps/web/lib/server/db.ts`).

Gizli değerler (`POSTGRES_PASSWORD`, `PINATA_JWT`, botun X/Anthropic/Privy anahtarları, `XBOT_PRIVATE_KEY`,
`XBOT_INTERNAL_TOKEN`, `ADMIN_SESSION_SECRET`, `POINTS_ADMIN_TOKEN`, `ALERT_WEBHOOK_URL`, ücretli RPC adresleri ve
`KEEPER_PRIVATE_KEY`) yalnızca Coolify'daki kaynak değişkenlerinde durur; `.env`,
`brand/`, `docs/` ve kontrat kaynakları imajlara girmez.

### Adresler (GIWA Sepolia)

v2 kurulumu 2026-11-23'te yapıldı (başlangıç bloğu 42040099). Anahtarlar
`contracts/deployments/launchpad/91342.json`'daki adlardır.

| Anahtar | Kontrat | Adres |
|---|---|---|
| `factory` | LaunchFactory | `0xBDBe7c68e8238E86d8bd161ebA81c375d3F67448` |
| `hook` | LaunchHook | `0x4A4c5feA13A18D86d0462D75D538D88EdD57eaCC` |
| `escrow` | FeeEscrow | `0x5358D742E935210AE4503Bbf1D4b063B3563543b` |
| `tokenDeployer` | LaunchTokenDeployer | `0x0903258485741dF1Cb4397cFfD400d02C3f40f51` |
| `dividendImpl` | Dividend (implementasyon) | `0x38AaDEe44d80A386c92d5a07d21b869c72bA9dBF` |
| `dividendDeployer` | DividendDeployer | `0x5952C11E04cFfC7Eb1b149aC5f2bCa12fb8a7539` |
| `claimHelper` | DividendClaimHelper | `0xEF4e87Cc87d4C03705Da7A368582a3e277b78F56` |
| `operationsLib` | LaunchOperations (bağlı kütüphane) | `0x30992833f750256ED5366B708199840A18413B25` |
| `announcements` | AnnouncementRegistry | `0x8D2a33D6AEcF55E0dDCa8507918e3184d12a1459` |
| `swapRouter` | SwapRouter | `0x6711C0a2aFd06bc979B1Db1da4Af65DcCB930FD8` |
| `launchBuyAdapter` | LaunchBuyAdapter | `0x61D5c94B0D6af7504db4bCAc677E744cf659d609` |
| `dojangGate` | DojangGate | `0xA8322668B6D376A61998B3Af18FaB355C3120fB4` |
| `ballast` | BALLAST | `0x27C2C223AA4fEBd40CcC9c63f7e2ccC3bD92Cccc` |
| `dojang` | DojangScroll | `0xd5077b67dcb56caC8b270C7788FC3E6ee03F17B9` |
| `poolManager` | Uniswap v4 PoolManager | `0xc1A171a22F5Ad75F6251F0d4E6abe281EfdF3216` |
| `stateView` | StateView | `0xb4DF17162463aF6BBABf2F6d67E15A6aaeEE8BeE` |
| `quoter` | V4Quoter | `0x22F288b01b55089a4d81ccdCD8A410FDb726ec85` |
| `weth` | WETH (OP Stack önyüklemesi) | `0x4200000000000000000000000000000000000006` |
| `admin`, `treasury` | Sahip, hazine | `0x9Aaf95952C102DbeE73B31D0e042C3D369A0Bf86` |
| `startBlock` | Indexer başlangıç bloğu | `42040099` |

JSON ayrıca `launchValidation`, `ballastPoolId`, `ethStartTick`, `attesters`, `priceUpdater`, `dojangWired`,
`deployer` ve `chainId` taşır. `dojangWired` yalnızca kurulumda patch'in uygulandığını söyler; Dojang muafiyetinin açık
olduğunu göstermez (bugün DojangGate'in router'ı `0x0`, muafiyet kapalı; zincirde `DojangGate.swapRouter()`).

## Lisans

Kontratların tamamı (`contracts/src/launchpad/`, `periphery/`, deploy betikleri) MIT lisanslıdır. Bağımlılıklar kendi
lisanslarındadır (Uniswap v4-core'un bir kısmı BUSL-1.1).
