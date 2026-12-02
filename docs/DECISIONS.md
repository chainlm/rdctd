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
