# Rdctd — mimari

Kararların kendisi: [DECISIONS.md](DECISIONS.md). Bu belge parçaların ne olduğunu, nasıl bağlandığını ve bugün hangi
durumda olduğunu anlatır.

```
Kullanıcı (EOA / Base Account)
   │
   ├─ apps/web (Next.js, Vercel) ── @rdctd/sdk ── Inco istemcisi (@inco/ctoken)
   │        │ REST + SSE
   │        ▼
   │   apps/indexer (Ponder + Postgres + Hono API)      apps/keeper (açılış fiyatı)
   │                                                     apps/monitor (yönetici olayları, uyarı)
   ▼
Base
   ├─ Çekirdek (port): LaunchFactory, LaunchHook, FeeEscrow, Dividend*, LaunchToken, AnnouncementRegistry
   ├─ Çevre: SwapRouter, LaunchBuyAdapter, ShieldRouter
   └─ Dış: Uniswap v4 PoolManager / Quoter / StateView, Inco WrapperFactory + CommonVault + sarmalayıcılar,
           yaptırım oracle'ı
```

## Durum

| Parça | Durum |
|---|---|
| `contracts/` | Base Sepolia'da canlı (2026-12-02, blok 66555919). Ana ağa deploy edilmedi. |
| `packages/sdk` | Base'e uyarlandı; şifreli katmanın çağrı kurucuları (`shield.ts`) eklendi. |
| `apps/indexer`, `apps/keeper`, `apps/monitor` | Base'e uyarlandı. Yerel bir Base Sepolia çatalında (anvil) üçü de gerçek deploy'a karşı denendi; canlı ağda henüz çalışmadı. |
| `apps/web` | Bütün sayfalar yazıldı. Yerelden canlı Base Sepolia deploy'una bağlanıp çalışıyor; henüz Vercel'e deploy edilmedi. |
| `deploy/` | Servisler için Docker Compose (Postgres, indexer, API, keeper, monitor). Coolify'da depo kökündeki `docker-compose.coolify.yml` kullanılır (`deploy/coolify/README.md`); testnet sunucusunda bir kez geçici adla çalıştırılıp doğrulandı (2026-12-02), Coolify üzerinden kurulum sürüyor. |

## Kontratlar (`contracts/`)

Foundry, solc 0.8.26, `via_ir`, EVM `cancun`. Kaynağın kökeni ve port notları:
[contracts/src/launchpad/README.md](../contracts/src/launchpad/README.md).

**Çekirdek.** `LaunchFactory` bir launch'ı tek işlemde kurar: token'ı CREATE2 ile basar (adres `dc7d` ile biter),
arzın tamamını hook'a verir, havuzu açar ve arzı açılış fiyatından itibaren tek taraflı, çekilemeyen likidite olarak
yerleştirir. `LaunchHook` bütün launch havuzlarının ortak v4 hook'udur: her alım ve satımdan vergiyi keser, açılışın
ilk 20 saniyesinde sniper ek payını uygular. Vergi `FeeEscrow`'da birikir ve yaratıcının seçtiği paylara bölünür;
temettü payı token başına bir `Dividend` kontratında tutulur ve token her transferde tutanların payını ona bildirir.

**Çevre.**
- `SwapRouter`: tek havuzlu alım satım. `hookData`'nın ilk kelimesine ödeyeni yazar.
- `LaunchBuyAdapter`: yaratıcının launch ile aynı işlemdeki ilk alımı.
- `ShieldRouter` (yeni, sahipsiz, yükseltilemez):
  - `buyAndShield`: havuzdan alır ve çıktının tamamını alıcının şifreli bakiyesine sarar. Alıcının açık bakiyesi hiç
    oluşmaz. Sarmalayıcı yoksa yolda açılır.
  - `shield`: eldeki açık bakiyeyi sarar.
  - `ensureWrapper`: token'ın sarmalayıcısını açar.
  - Ödeyen ve alıcı yaptırım oracle'ına sorulur (oracle adresi sıfırsa kontrol kapalıdır).

Satış için kontrat yoktur: sarmalayıcının `unwrap` çağrısı çağıranın şifreli bakiyesinden yakar ve Inco ağının
imzaladığı bir kanıt ister. Kanıtı yalnızca bakiyenin sahibi alabilir, o yüzden açma işlemini kullanıcı kendi yapar,
ardından `SwapRouter`'da satar.

**Deploy.** `script/DeployLaunchpad.s.sol` Base (8453), Base Sepolia (84532) ve anvil (31337) içindir. Ana ağda
hiçbir değerin varsayılanı yoktur ve `_requireProduction` sonucu denetler. Betik ETH ve USDC'yi karşı token olarak
kaydeder, Inco kasasını varsayılan temettü hariç tutma listesine ekler, ilk (genesis) launch'ı yapar ve
`contracts/deployments/launchpad/<chainId>.json` dosyasını yazar. Sarmalayan betik: `scripts/deploy-launchpad.sh`.

**Zincirdeki dış adresler** (zincirden okunarak doğrulandı, 2026-12-02):

| | Base (8453) | Base Sepolia (84532) |
|---|---|---|
| PoolManager | `0x498581fF718922c3f8e6A244956aF099B2652b2b` | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| StateView | `0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71` | `0x571291b572ed32ce6751a2cb2486ebee8defb9b4` |
| V4Quoter | `0x0d5e0F971ED27FBfF6c2837bf31316121532048D` | `0x4a6513c898fe1b2d0e78d3b0e0a4a151589b1cba` |
| USDC | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| Inco WrapperFactory | `0x6f9a0ECD77C3Dade8Dc14a507cAbABFD746575f8` | aynı adres |
| Inco CommonVault | `0x35A38eFec618cD1924CBf4FB84bE187323Fa7E55` | aynı adres |
| Yaptırım oracle'ı | `0x3A91A31cB3dC49b4db9Ce721F50a9D076c8D739B` (kodu var, `isSanctioned` yanıt veriyor; Chainalysis'in resmi kontratı olduğu ayrıca teyit edilmeli) | yok (bu adreste kod yok) |
| Chainlink ETH/USD | `0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70` | kullanılmıyor (test ağı da ana ağ fiyatını gösterir) |

**Base Sepolia deploy'u** (tam liste: `contracts/deployments/launchpad/84532.json`):

| | Adres |
|---|---|
| LaunchFactory | `0x956F03035CaeDaddD7FE13AE48F128E0c1c60477` |
| LaunchHook | `0xe386d3a7e767E8cEe995e48202b55e1A7041EAcc` |
| FeeEscrow | `0xd705362E63520F67FB9E9c11B6F86C2b9953e881` |
| SwapRouter | `0xc75D911aB9bf2E5b77f82E92267aD1fEA909Fc74` |
| LaunchBuyAdapter | `0x9BB3a507d0b7b89e66D04F45c65B0fa3E49ac6B6` |
| ShieldRouter | `0x2E48a7b9D55aC4fE36cF3329835162c994EBeCE3` |
| AnnouncementRegistry | `0x0fD1937B15fD741F18500bf816e73F81cEcd95ab` |
| Genesis token | `0x38b3ab055B1FFA2E64E2f42C94685F779f15DC7D` |
| Sahip ve gelir adresi | `0xb78Bcab2fAa2f0308B90eE9bc94fF53542455DFF` |
| Fiyat güncelleyici (keeper) | `0x16E07544Df4cC0B982FB5dF382685672ef4647B3` |

Test ağında yaptırım oracle'ı yok; ShieldRouter'daki kontrol kapalı kuruldu.

**Testler.** `forge test` 250 test (1 atlanan). `test/fork/BaseFork.t.sol` yalnızca `BASE_FORK_RPC` verilince çalışır:
gerçek PoolManager ve gerçek Inco fabrikasına karşı launch, alım + sarma ve temettü hariç tutmayı doğrular. Açma
(unwrap) akışı fork'ta denenemez; kanıt Inco ağından gelir, Base Sepolia'da canlı denenecek.

## SDK (`packages/sdk`, `@rdctd/sdk`)

Kontratların tipli ABI'leri, deployment adresleri ve saf yardımcılar. Bağımlılığı yalnızca viem'dir.

| Dosya | İçerik |
|---|---|
| `generated/` | `scripts/gen.mjs` çıktısı: Foundry derlemesinden ABI'ler ve `contracts/deployments/launchpad/*.json` |
| `deployments.ts` | `getLaunchpadDeployment(chainId)`; eksik anahtarlı dosyayı reddeder |
| `launchpad.ts` | ağ çözümü (`base-sepolia` varsayılan, `base` adıyla istenir), havuz anahtarı ve fiyatı, `dc7d` tuz madenciliği, açılış piyasa değeri, `buildLaunchParams` |
| `fees.ts` | `FeeMath`'in ikizi: vergi doğrulama, sniper ek payı, önizleme |
| `pool.ts` | v4 PoolKey / PoolId, Chainlink ETH/USD (Base) |
| `shield.ts` | şifreli katman: sarmalayıcı ABI'leri, `buyAndShieldCall`, `shieldCall`, `unwrapCall`, `revealAndSellCalls` ve `ConfidentialBackend` arayüzü |
| `edge.ts` | ters vekil arkasında istemci adresi (API hız sınırları için) |

Şifreli katmanla ilgili her şey `shield.ts` içindedir; katman ileride değişirse çağıranlar değişmez. Inco'nun kendi
istemcisi SDK'ya bağımlılık olarak girmez: zincir dışı işleri (bakiye çözme, şifreli gönderim, açma kanıtı)
`ConfidentialBackend` arayüzü tanımlar, site bunu Inco istemcisi üzerine bir kez uygular.

## Indexer, keeper, monitor (`apps/`)

**Indexer** (Ponder 0.17, Postgres ya da yerelde PGlite, Hono API, SSE `/live`).

- *PoolManager'a abone olmaz.* Base'in PoolManager'ı ortaktır; `Swap` ve `Initialize` olayları zincirdeki bütün v4
  havuzlarınındır ve hook'a göre süzülemez. Indexer yalnızca kendi hook'unun olaylarını izler ve her birinin ait olduğu
  PoolManager kaydını aynı işlemin makbuzundan okur (`src/receipt.ts`): `PoolRegistered` → `Initialize` (havuz
  satırı), `Trade` → hemen önceki `Swap` (tutarlar, yeni fiyat). Launch ya da işlem başına bir makbuz isteği.
- *İşlemi yapan.* Hook'un `Trade` olayı ödeyeni içermez (yalnızca router'ı). İşlemi yapan, aynı makbuzdaki token
  transferinden çıkarılır: alımda PoolManager'dan token'ı alan, satımda PoolManager'a token'ı veren. Al-ve-sar
  işleminde token ShieldRouter'a gider; o zaman router'ın `Shielded` olayındaki alıcı yazılır.
- *Şifreli katman.* Sarma, token'ın Inco ortak kasasına transferidir; açma, kasadan çıkan transferdir. İkisi de
  `shield_event` tablosuna yazılır, token'ın `shieldedSupply` alanı kasanın o token'daki bakiyesidir. Kasa "holder"
  sayılmaz. Sarmalayıcı adresi fabrikanın `WrapperCreated` olayından gelir. Şifreli bakiyeler arasındaki transferler
  görünmez ve indekslenmez.
- *Fiyat.* USDC ile eşleşen launch'ların ETH karşılığı, Base'deki Chainlink ETH/USD beslemesinin o bloktaki
  değerinden hesaplanır.
- API: `/tokens`, `/tokens/:a` (içinde `shieldedSupply`, `wrapper`), `/tokens/:a/trades|candles|holders|shield|fees|announcements`,
  `/trades/recent`, `/shield/recent`, `/accounts/:a`, `/stats*`, `/quotes`, `/policy`, `/prices`, `/lag`, `/live`.

**Keeper.** Karşı token'ların açılış tick'ini fiyatla günceller (`setQuoteStartTick`); varsayılan kuru çalıştırmadır.
ETH/USD iki kaynaktan gelir: Base'deki Chainlink beslemesi ve Coinbase; ikisi %2 içinde anlaşmazsa döngü atlanır.

**Monitor.** Sahip düzeyindeki zincir olaylarını (sahiplik, vergi politikası, karşı token kayıtları, temettü
hariç tutmaları) ve servislerin ayakta olup olmadığını izler, bir webhook'a uyarı gönderir. Anahtar görmez, işlem
göndermez. Konumu `DATABASE_URL` varsa Postgres'te (`rdctd_app.monitor_state`), yoksa bellekte tutar.

Barındırma: indexer, API, keeper ve monitor Coolify'da tek Docker Compose uygulaması (testnet mevcut Hetzner sunucusunda, mainnet ayrı sunucuda); web Vercel'de.

## Web (`apps/web`)

Next.js 16 (App Router, Cache Components), Tailwind 4, wagmi 3 / viem 2, TanStack Query. Sayfalar statik kabuk olarak
önceden üretilir; piyasa verisi tarayıcıda indexer API'sinden okunur ve `/live` akışıyla güncellenir.

- **Tasarım dili** chatcn'in kendi temasıdır (nötr gri skala, Geist yazı, açık ve koyu), ai-sdk.dev çizgisinde.
  `app/globals.css` dosyasının neredeyse tamamı shadcn ve chatcn tarafından üretilir; sondaki küçük "Rdctd" bloğu
  yalnızca rakam yazısını, artış/düşüş renklerini ve sansür şeridini ekler. Özel tema yazılmaz.
- **Arayüz hazır bileşenlerden kurulur, elle çizilmez.** `components/ui/chatcn`: düğme, menü, pencere, ipucu,
  veri tablosu (Markets), istatistik kartları, komut paleti (⌘K token arama), durum rozeti, grafik.
  `components/reactbits`: karakter alanı arka planı (LetterGlitch) ve metin çözme animasyonu (DecryptedText).
  `components/redacted.tsx` sansür şeridi (`Redacted`) ve sahibinin açabildiği değer (`Reveal`).
- **Cüzdan:** Base Account, tarayıcının duyurduğu cüzdanlar ve (proje kimliği verilirse) WalletConnect. Hazır cüzdan
  kiti yok; bağlantı penceresi bizim.
- **Veri katmanı** (`lib/`) Ballast'tan taşındı ve uyarlandı: API istemcisi ve tipleri, sorgu kancaları, canlı akış.
- **Gizli katman** `lib/confidential.ts` içinde Inco istemcisine (`@inco/ctoken`) bağlanır; istemci ilk kullanımda
  yüklenir. Bakiye yalnızca kullanıcı isteyince, kendi tarayıcısında çözülür.
- **Yerel geliştirme:** `bash scripts/dev-fork.sh` Base Sepolia'nın yerel bir çatalını açar, launchpad'i oraya kurar
  ve birkaç launch ile işlem ekler; ardından indexer ve site o çatala karşı çalıştırılır. `stop` her şeyi geri alır.

Sayfalar: Tokens · Token · Launch · Activity · Analytics · Docs · Profile · Admin · Terms / Privacy / Disclosures.
Hepsi yazıldı ve yerel bir Base Sepolia çatalında gerçek veriyle tarayıcıda denendi. Yer tutucu sayfa kalmadı.

- **Token görselleri:** sunucuda `PINATA_JWT` varsa IPFS'e (Pinata) yüklenir; yoksa görsel tarayıcıda 128 px'e
  küçültülüp token'ın kendi zincir üstü meta verisine `data:` adresi olarak yazılır (hesap ve barındırma gerekmez).
- **İlk giriş onayı:** Terms, Privacy ve Disclosures için sürümlü, zincire göre ayrı tutulan onay penceresi.
- **Ülke kısıtı:** `proxy.ts`, `x-vercel-ip-country` başlığına göre engelli ülkelere 451 döndürür. Liste
  `BLOCKED_COUNTRIES` ile verilir; varsayılan yalnızca kapsamlı yaptırım altındaki dört ülkedir ve bir başlangıçtır.
- **Hukuki metinler** test ağı için projenin kendi yazdığı metinlerdir, bir hukukçu görmedi; ana ağ derlemesinde
  sayfalar bunu açıkça yazar (`LEGAL_READY`).
- **Canlı ağda denenecekler:** gizli bakiyeyi okuma (Reveal), açma (Make public) ve gizli gönderim Inco ağına bağlı
  olduğu için yerel çatalda çalışmaz; ilk denemeleri Base Sepolia deploy'undan sonra yapılır.

Kararlar: [DECISIONS.md](DECISIONS.md), "Frontend".
