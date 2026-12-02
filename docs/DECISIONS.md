# Rdctd — kilitli kararlar

Kararlar 2026-12-01/02'de proje sahibiyle tek tek alındı. Buradaki bir satırı değiştirmek, önce sahibiyle konuşmak
demektir. Parçaların nasıl bağlandığı: [ARCHITECTURE.md](ARCHITECTURE.md).

## Bankr'a geçiş (2026-12-03)

Launchpad kendi kontratlarımızdan Bankr'ın kontratlarına (Launch SDK, `@bankr/launch-sdk`) taşınıyor; gerekçe Bankr'ın
görünürlüğü. Aşağıdaki tablolarda bununla çelişen satırlar (çekirdek, vergi aralığı, protokol payı, launch ücreti,
temettü, yönetim, testnet) geçiş tamamlanınca bu bölüme göre güncellenecek.

| Konu | Karar |
|---|---|
| Kontratlar | Bankr'ın canlı kontratlarında kendi launchpad'imiz. Havuz, vergi, likidite kilidi ve sniper koruması Bankr'ın; bizim kodumuz yalnızca gizli alım router'ı. |
| Gizlilik | Inco aynen kalır: token doğrudan Inco'ya sarılır. Ara kasa (`RedactVault`) yok. |
| Platform payı | Bankr'ın %10'u çıktıktan sonra kalan ücretin **%30'u** (launchpad payee). %1 vergide işlemin ~%0,27'si. |
| Temettü | **Kapalı**: yaratıcının holder payı launchpad'de en fazla 0. Holder'lar yalnızca Bankr'ın mecburi ödülünü alır (BNKR); gizli arza düşen dilimi Inco kasasında kalır (bilerek kabul). |
| Testnet | Base Sepolia sitesi kapatıldı ("Coming soon"). Bankr testnet'te yok; geliştirme ve test Base ana ağının yerel kopyasında (fork) gerçek kontratlarla. |
| Neden ara kasa değil | Kasa ödülden yalnızca kendi `excludeSelf()` çağrısıyla çıkabilir; Inco'nun `CommonVault`'u bunu çağıramaz. Fork'ta ölçüldü: doğrudan sarılan token'lar ödülü bakiye oranında alıyor, ara kasa almıyor. Temettü kapalıyken kayıp küçük olduğundan ara kasanın saklama riski gereksiz. |

### Launchpad ayarları

Kod: `packages/sdk/src/bankr.ts`; uygulayan betik `packages/sdk/scripts/bankr-launchpad.mts`, deneme ortamı
`scripts/bankr-fork.sh` (Base ana ağının yerel kopyası). 2026-12-03'te fork'ta gerçek sahip adresiyle kuruldu, Bankr'ın
kontratları hepsini kabul etti ve bir deneme launch'ı doğrulandı.

| Karar | Bankr ayarı |
|---|---|
| Vergi alım ve satımda ayrı, %1–%10, launch'ta donar | `steadyPips` %1–%10 (varsayılan %1), alım ve satım `fees` ile ayrı |
| Sniper koruması varsayılan açık, %99'dan 20 sn'de vergiye iner, yaratıcı kapatabilir | `startPips` %0–%99 (varsayılan %99), `decaySecs` 0–20 (varsayılan 20) |
| Sniper fazlası platforma | payee `decayShareBps` %100, `decayAutoLpBps` 0 |
| Platform payı %30 | tek payee (sahip EOA), Bankr'ın %10'undan sonra kalanın %30'u |
| Temettü yok | `holdersBps` en fazla 0 |
| Ekip payı ve vesting yok | `vestBps`, `vestToHoldersBps`, `vestedTotalBps` en fazla 0; `allocations` kapalı |
| Arz 1 milyar | `supply` sabit |
| Açılış piyasa değeri 5.000 $ | `startFdvUsd` varsayılan 5.000, aralık 2.500–10.000 (Bankr aralıktan fiyat penceresi hesaplar; tek değer her launch'ı reddettirir) |
| Cüzdan sınırı yok (Inco kasası bütün gizli bakiyeleri tutar) | `capSecs` en fazla 0 |
| İlk alım var, yaratıcının açık bakiyesine | `devBuy` açık, en fazla arzın %100'ü |
| Karşı token ETH ve USDC | WETH ve USDC listede, listelenmemiş token kapalı |
| Adres eki `dc7d` | `setVanity` 0xdc7d, 4 hane |
| Yaratıcı kendi payını otomatik likiditeye ve geri alıp yakmaya ayırabilir | `autoLpBps`, `buybackBps` %0–%100, varsayılan 0 |
| Kapsam dışı | referans, uzantılar, ileri tarihli başlangıç, devralma kapalı; launchpad açık (imzacı yok) |

Deneme launch'ı (%3 alım / %5 satım vergisi): adres `…dc7d` ile bitti; alımın %3'ünün dağılımı Bankr %0,15, holder'lar
(BNKR) %0,15, platform %0,81, yaratıcı %1,89. Sniper penceresinde 0,01 ETH, pencereden sonrakinin 16'da birini aldı;
token Inco'ya doğrudan sarıldı.

**Kaybolan bir yol:** Bankr token metadatasını bir bağlantı olarak ve en fazla 2.048 bayt saklıyor. Bugünkü ücretsiz
resim yöntemi (128 px resmi zincire `data:` adresi olarak yazmak, ~7.800 karakter) sığmaz; resim ve metadata için IPFS
(Pinata) gerekir.

**Karar (2026-12-03): Pinata.** Launch'ta resim ve metadata JSON'u (name, symbol, description, image, external_url,
tweet_url) Pinata'ya sabitlenir, token'a `ipfs://` bağlantısı yazılır. Anahtar (`PINATA_JWT`) yalnızca sunucuda durur.
Ücretsiz plan 500 dosya (launch başına 2: ~250 launch) ve 1 GB; dolunca ücretli plana geçilir. Kendi sunucumuzda
saklamak ve Filebase da değerlendirildi.

## Ürün

| Konu | Karar |
|---|---|
| Ad | **Rdctd**, alan adı rdctd.fun. Arayüz yalnızca İngilizce. |
| Ne | Base üzerinde token launchpad'i. Her token doğrudan kilitli likiditeli bir Uniswap v4 havuzunda doğar; isteyen bakiyesini şifreli token'a sarar ("redact") ve geri açar ("reveal"). |
| Zincir | Base ana ağı (8453). Geliştirme ve uçtan uca deneme Base Sepolia'da (84532). |
| Kod tabanı | Sahibin kendi projesi Ballast'ın (GIWA Sepolia'da Clanker v5 portu) bağımsız kopyası, yeni git geçmişiyle. |
| Sürüm | Tam ürün olarak inşa edilir; MVP ya da kademeli sürüm yok. |

## Kontratlar

| Konu | Karar |
|---|---|
| Çekirdek | Clanker v5 "tax suite" portu. Çekirdeğe dokunulmaz; Ballast'ın Dojang (KYC) eklemesi geri alındı. |
| Token adresi | Her token adresi `dc7d` ile biter (`TOKEN_ADDRESS_SUFFIX = 0xdc7d`); tuzu yaratıcının tarayıcısı bulur. |
| Vergi | Alım ve satım ayrı, %1–%10. Yaratıcı seçer, launch'ta donar. |
| Protokol payı | Verginin %10'u; işlemin en az %0,5'i, en çok %1'i. |
| Sniper koruması | Varsayılan açık, yaratıcı kapatabilir. Toplam ücret %99'dan başlar, 20 saniyede normal vergiye iner; fazlası protokole gider. |
| Launch ücreti | 0,0005 ETH. |
| İlk alım | Var; yaratıcının **açık** bakiyesine gider. |
| Karşı token'lar | ETH ve USDC. Başka kripto çiftleri ve hisse token'ları yönetici tarafından eklenir; arayüz bunları uyarıyla gösterir. |
| Yönetim | Factory sahibi ve protokol gelir adresi tek bir EOA. Timelock yok. |
| Doğrulama | Kendi testlerimiz (birim, fuzz, Base fork) ve Base Sepolia'da uçtan uca deneme. Dış denetim yok. |

## Gizlilik

| Konu | Karar |
|---|---|
| Katman | Inco'nun hazır şifreli token'ı (`WrapperFactory`; her ERC-20 için bir sarmalayıcı). Kendi şifreli token'ımızı yazmıyoruz. |
| Ne gizli | Yalnızca bakiye ve şifreli transferlerin tutarı. Adresler açık; sarma ve açma tutarları açık. |
| Kim | Herkes sarabilir, yaratıcı dahil. |
| Temettü | Yalnızca açık bakiyelere. Inco'nun ortak kasası (`CommonVault`) her launch'ta temettüden hariç tutulur; sarılı bakiyelerin payı açık tutanlara kalır. |
| Satış | Kontrat yok: şifreli bakiye önce açılır, sonra SwapRouter'da satılır. EOA'da ardışık işlemler, Base Account'ta tek toplu çağrı (EIP-5792). |
| Uyum | Kendi router'ımızda (ShieldRouter) yaptırım listesi kontrolü ve arayüzde ülke kısıtı. Kasa düzeyinde Inco'nun kendi kara listesi geçerlidir. |

## Frontend

| Konu | Karar |
|---|---|
| Yığın | Next.js 16, Tailwind 4, wagmi 3 / viem 2; Vercel'de. |
| Arka uç | Indexer, API, keeper ve monitor Coolify'da tek Docker Compose uygulaması (`docker-compose.coolify.yml`, [deploy/coolify/README.md](../deploy/coolify/README.md)). Testnet mevcut Hetzner sunucusunda; **mainnet ayrı bir sunucuda** (2026-12-02). |
| Bileşenler | chatcn (yalnızca ücretsiz olanlar) ve React Bits. |
| Cüzdan | Harici cüzdanlar ve Base Account (passkey). |
| Tasarım | chatcn'in kendi görsel dili (ai-sdk.dev çizgisi: Geist, nötr siyah-beyaz, sade yüzeyler), koyu ve açık. Arayüz chatcn ve React Bits bileşenlerinden kurulur. Sansür fikri yalnızca marka imzası olarak kalır (logo şeridi, gizli değerlerin şeridi). İlk denenen "sansürlü belge" kostümü ve elle çizilen taslaklar reddedildi (2026-12-02). Ballast'ın arayüzüne benzemez. |
| Sayfalar | Tokens (ana sayfa) · Launch · Activity · Analytics · Docs · Profile; ayrıca `/admin`, `/terms`, `/privacy`, `/disclosures` ve ilk girişte onay penceresi. |

## Kapsam dışı

Gizli masa (ghost desk), şifreli bakiyeye temettü, gizli adresler, Poppy / ajan, Airdrop, Builders, X'ten launch,
Watchlist, yorumlar, portföy ve kâr-zarar, çoklu dil.

## Bilerek kabul edilen riskler

- **Tek anahtar.** Sahip ve gelir adresi tek EOA'dır; gelir adresi her havuza açılışta kalıcı olarak yazılır.
- **Dış denetim yok.** Yeni yazılan `ShieldRouter` dahil.
- **Inco'ya bağımlılık.** Inco'nun 4/6 Safe'i şifreli token'ları durdurabilir ve adres kara listeye alabilir. Şifre
  çözme Inco'nun güvenli donanım (TEE) ağına bağlıdır: ağ kapalıyken kimse bakiyesini açamaz.
- **Hisse token'ları.** Kendi durdurma ve kara liste yetkileri vardır; bu yetkiler onlarla eşleşen havuzları etkiler.
- **Lisans.** Uniswap v4'ün BUSL-1.1 lisanslı üç kütüphanesi dolaylı bağımlılıktır; hukukçuya sorulmadı.
