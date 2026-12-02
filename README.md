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
apps/indexer/    Ponder + API            (henüz Base'e uyarlanmadı)
apps/keeper/     açılış fiyatı güncelleyici (henüz Base'e uyarlanmadı)
apps/monitor/    yönetici olay izleme     (henüz Base'e uyarlanmadı)
deploy/          sunucu düzeni            (henüz uyarlanmadı)
scripts/         deploy, doğrulama, logo sabitleme
```

`apps/web` henüz yok.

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

## Deploy

Ortam değişkenlerinin adları: [.env.example](.env.example). Gerçek değerler yalnızca `.env` dosyasında durur ve
depoya girmez.

Base Sepolia, önce deneme (hiçbir şey gönderilmez), sonra gerçek:

```bash
DRY_RUN=1 bash scripts/deploy-launchpad.sh
```

```bash
bash scripts/deploy-launchpad.sh
```

Base ana ağı ham özel anahtar kabul etmez; keystore ya da donanım cüzdanı ister:

```bash
SIGNER_ARGS="--account <keystore adı>" CONFIRM_CHAIN_ID=8453 bash scripts/deploy-launchpad.sh base
```

Kaynak kodunu zincir gezgininde yayımlamak:

```bash
bash scripts/verify-launchpad.sh 84532
```

## Lisans

Kontratlar MIT. Çekirdek, Base'de yayımlanmış MIT lisanslı bir launch paketinin portudur
([port notları](contracts/src/launchpad/README.md)); `SwapRouter`, `LaunchBuyAdapter` ve `ShieldRouter` bizimdir.
Uniswap v4'ün BUSL-1.1 lisanslı kütüphaneleri dolaylı bağımlılıktır.
