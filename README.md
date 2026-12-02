# rdctd

Base üzerinde bir token launchpad'i. Her token launch işleminde doğrudan kilitli likiditeli kendi Uniswap v4
havuzunda doğar; isteyen bakiyesini şifreli token'a sarar ve bakiyesi zincirde görünmez olur.

- **Launch:** Sabit arz (1 milyar token), tamamı havuza tek taraflı yerleştirilir. Bonding curve ve mezuniyet yoktur;
  likiditeyi kimse çekemez. Token adresi `dc7d` ile biter. Launch ücreti 0,0005 ETH.
- **Vergi:** Alım ve satım için ayrı, %1–%10, launch'ta donar. Protokol verginin %10'unu alır (işlemin en az %0,5'i,
  en çok %1'i); kalanı yaratıcının seçtiği paylara gider: yaratıcı, yakım, tutanlara temettü.
- **Açılış koruması:** Toplam ücret %99'dan başlar, 20 saniyede normal vergiye iner.
- **Redact / Reveal:** Alırken ya da sonradan bakiye Inco'nun şifreli token'ına sarılır. Bakiye ve şifreli
  transferlerin tutarı gizlidir; adresler, sarma ve açma tutarları açıktır. Temettü yalnızca açık bakiyelere ödenir.
- **Karşı token'lar:** ETH ve USDC.

Kararlar: [docs/DECISIONS.md](docs/DECISIONS.md) · Mimari ve güncel durum: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Depo

```
contracts/       Foundry: src/launchpad (çekirdek + periphery), script, test
packages/sdk/    @rdctd/sdk: ABI'ler, deployment'lar, yardımcılar, şifreli katman
apps/indexer/    Ponder + API
apps/keeper/     açılış fiyatı güncelleyici
apps/monitor/    yönetici olay izleme
apps/web/        site (Next.js)
deploy/          sunucu düzeni: Coolify (deploy/coolify) ve düz Docker Compose
scripts/         deploy, doğrulama, logo sabitleme
```

## Geliştirme

Gerekenler: Node ≥ 22, pnpm 10, Foundry.

```bash
git submodule update --init --recursive
pnpm install
```

Kontratlar:

```bash
cd contracts && forge test
```

Base ana ağ fork testi (gerçek Uniswap v4 ve Inco kontratlarına karşı) yalnızca bir RPC verilince çalışır:

```bash
cd contracts && BASE_FORK_RPC=https://mainnet.base.org forge test --match-path "test/fork/*"
```

SDK (kontratlar derlendikten sonra ABI'leri yeniden üretir, sonra test eder):

```bash
pnpm abis && pnpm --filter @rdctd/sdk test
```

## Yerel oyun alanı

Gerçek bir deploy ya da test ETH'i olmadan siteyi ve indexer'ı denemek için: Base Sepolia'nın yerel bir çatalı,
üzerinde launchpad ve birkaç örnek token.

```bash
bash scripts/dev-fork.sh
```

Betik bitince indexer'ı ve siteyi başlatacak komutları yazar. Kapatmak ve çatalın adreslerini geri almak için:

```bash
bash scripts/dev-fork.sh stop
```

## Test ağına çıkış (Base Sepolia)

Ortam değişkenlerinin adları: [.env.example](.env.example). Gerçek değerler yalnızca `.env` dosyasında durur ve
depoya girmez.

1. **Cüzdanlar.** `.env` içinde iki cüzdan olur: sahip (deploy eder, factory'nin sahibi ve protokol gelir adresi) ve
   keeper (yalnızca açılış fiyatını güncelleyebilir). İkisine de Base Sepolia ETH'i gönderilir.
2. **Deneme.** Hiçbir şey göndermeden bütün deploy'u simüle eder ve maliyeti yazar:

```bash
DRY_RUN=1 bash scripts/deploy-launchpad.sh
```

3. **Deploy.** Kontratları kurar, ilk token'ı launch eder, adresleri `contracts/deployments/launchpad/84532.json`
   dosyasına yazar ve SDK'yı yeniden üretir:

```bash
bash scripts/deploy-launchpad.sh
```

4. **Kaynak kodunu yayımla** (zincir gezgininde doğrulama):

```bash
bash scripts/verify-launchpad.sh 84532
```

5. **Adresleri commit et:** `contracts/deployments/launchpad/84532.json` ve `packages/sdk/src/generated/`.
6. **Servisler.** Coolify'da tek bir Docker Compose uygulaması: [deploy/coolify/README.md](deploy/coolify/README.md)
   (dosya: `docker-compose.coolify.yml`). Coolify olmayan bir sunucuda `deploy/.env.example` dosyasını `deploy/.env`
   olarak doldur, sonra:

```bash
INDEXING_ID=$(bash scripts/indexing-id.sh) docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

   ve API'yi (42069) TLS'li bir ters vekilin arkasına koy.
7. **Site.** `apps/web` Vercel'e deploy edilir; `apps/web/.env.example` içindeki değişkenler (en azından
   `NEXT_PUBLIC_INDEXER_URL`) Vercel'de tanımlanır.

Base ana ağı ham özel anahtar kabul etmez; keystore ya da donanım cüzdanı ister:

```bash
SIGNER_ARGS="--account <keystore adı>" CONFIRM_CHAIN_ID=8453 bash scripts/deploy-launchpad.sh base
```

## Lisans

Kontratlar MIT. Çekirdek, Base'de yayımlanmış MIT lisanslı bir launch paketinin portudur
([port notları](contracts/src/launchpad/README.md)); `SwapRouter`, `LaunchBuyAdapter` ve `ShieldRouter` bizimdir.
Uniswap v4'ün BUSL-1.1 lisanslı kütüphaneleri dolaylı bağımlılıktır.
