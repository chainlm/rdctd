# Ballast Launchpad (GIWA) — kararlar (v2)

Bu belge v2 launchpad'in karar defteridir. Parçaların nasıl bağlandığı: [ARCHITECTURE.md](ARCHITECTURE.md). Mainnet
hazırlığı: [MAINNET.md](MAINNET.md). Yol haritası: [ROADMAP.md](ROADMAP.md).

## 0. 2026-11-22: v2'ye geçiş

| Konu | Karar |
|---|---|
| Köken | Kontrat çekirdeği MIT lisanslı, üretimde kanıtlanmış bir vergili launch modelinin uyarlamasıdır; mekanik, sayılar, sabitler, struct alanları, olay ve hata adları değişmedi, yalnızca kontrat, kütüphane ve dosya adları Ballast'a göre verildi. Her dosya MIT SPDX etiketi taşır. Dosya haritası: `contracts/src/launchpad/README.md`. |
| Bizim eklediklerimiz | `periphery/SwapRouter.sol` (tek havuzlu v4 router), `periphery/LaunchBuyAdapter.sol` (creator'ın lansmanla aynı işlemdeki ilk alımı, SwapRouter üzerinden), `DojangGate.sol` ve onu hook ile factory'ye bağlayan `script/dojang-integration.patch`, deploy betiği (`script/DeployLaunchpad.s.sol` + `script/LaunchDeployLib.sol`) ve BALLAST genesis'i. |
| Silinenler | Bonding curve'lü eski launchpad (curve, graduation, `LaunchLocker`, `GraduationGuard`, `BuybackVault`, `FeeSplit`, `LaunchRouter`, `LaunchTeamVesting`), holder ücretlerinin Merkle epoch'ları (`HolderFeeDistributor` + fabrikası), topluluk devralması, göç (`migration/`), keeper ve publisher servisleri ile cron imajı, sitenin göç sayfaları ve SDK'nın bu özelliklere ait yardımcıları. Gerekçe: yeni modelde bunların karşılığı yok. Likidite lansmandan itibaren kilitli bir v4 havuzundadır (curve ve graduation gerekmez); ücretler swap içinde bölünür ve çekme tamamen pull'dur (zamanlanmış bir servis gerekmez); holder payları zincir üstünde, her transferde güncellenen bir dividend kontratında tutulur (Merkle yayıncısı gerekmez). |
| Uyuyan ürün | Floors ürünü (FloorVault, KEEL, STRIP) `floor-product-v1` etiketinde durur, ileride ayrı bir sürüm olarak dönebilir. |
| Dal | Yeniden yazım `v2` dalında yapılır; `main`'e birleşene kadar sunucuya hiçbir şey gitmez. GIWA Sepolia'daki eski kurulum (factory `0x9E08fEC7891fA2F187DB8D74c1390cF86700F736`) zincirde durur; v2 yeni bir adres setiyle kurulur. |
| Lisans | Kontratların tamamı MIT (2026-11-23: `DojangGate.sol` ve `interfaces/ILaunch.sol` da MIT'e çekildi). |

## 1. Ağ

| Konu | Karar |
|---|---|
| Ağ | GIWA. Mainnet henüz yok; önce GIWA Sepolia (chainId 91342, RPC `https://sepolia-rpc.giwa.io`, explorer `https://sepolia-explorer.giwa.io`). EVM `cancun` (transient storage). |
| Uniswap v4 | GIWA'da resmi kurulum yok. Testnet'te kendi kurulumumuz kullanılır: PoolManager `0xc1A171a22F5Ad75F6251F0d4E6abe281EfdF3216`, StateView `0xb4DF17162463aF6BBABf2F6d67E15A6aaeEE8BeE`, V4Quoter `0x22F288b01b55089a4d81ccdCD8A410FDb726ec85` (v4-core BUSL-1.1, üretim dışı kullanım serbest). Mainnet için resmi Uniswap v4 kurulumu ya da Uniswap lisans izni gerekir (MAINNET.md §1). |
| WETH | OP Stack önyüklemesi `0x4200000000000000000000000000000000000006`; yalnızca ETH ile eşleşen lansmanların dividend'leri için (§5). |
| Kimlik | Dojang Verified Address (`DojangScroll.isVerified(addr, attesterId)`, testnet `0xd5077b67dcb56caC8b270C7788FC3E6ee03F17B9`); testnet attester'ları UPBIT KOREA ve TESTNET FAUCET (§7). |

## 2. Model

| Konu | Karar |
|---|---|
| Arz | Her lansman sabit arzlı bir ERC-20'dir: 1.000.000.000 token (`launchSupply = 1e27`, 18 ondalık). Arzın tamamı **hook'a** basılır; creator'a ön tahsis yoktur. Token'ın sahibi, basıcısı, yakıcısı, durdurucusu yoktur. Sahip yeni lansmanların arzını `setLaunchSupply` ile 1e24–1e30 arasında değiştirebilir. |
| Havuz | Lansman, token ile seçilen quote varlığı (bugün ETH, `address(0)`) arasında PoolManager'da bir havuz açar: LP ücreti 0, tick spacing 200, hook `LaunchHook`. Bütün ekonomi hook'un vergisidir. |
| Likidite | Tek taraflı: arz, quote'un açılış tick'inden token tarafına doğru bant şablonuna göre yerleştirilir. Şablon tek banttır, `(0, TAIL, 10000)`: arzın tamamı açılış fiyatından kullanılabilir son tick'e kadar tek pozisyonda. İlk alım açılış tick'inden işler. Pozisyonlar hook'a aittir ve **likidite çeken bir kod yolu yoktur**; `beforeAddLiquidity`/`beforeRemoveLiquidity` hook dışındaki herkese `LiquidityLocked` ile döner. |
| Curve / graduation | Yok. Token lansman işleminden itibaren kilitli bir v4 havuzunda işlem görür. |
| Açılış fiyatı | Quote başına tek bir değer: `quoteConfig(quote).startTickToken0Frame` (token currency0 iken açılış tick'i; token currency1 ise işareti çevrilir, tick spacing'e kesilir). Deploy betiği ETH'nin tick'ini hedef açılış market cap'inden hesaplar (`OPENING_MCAP_USD`, varsayılan 5.000 USD, ve `ETH_USD`; spacing'e aşağı yuvarlanır). Tick'i sahip ya da `priceUpdater` değiştirir (§6). |
| Adres | Token CREATE2 ile `LaunchTokenDeployer`'dan, `keccak256(abi.encode(msg.sender, creatorSalt))` tuzuyla basılır; adres **`0xcccc` ile bitmek zorundadır** (`InvalidTokenAddressSuffix`). Creator tuzu zincir dışında bulur (ortalama 65.536 deneme; SDK `mineCreatorSalt`). Init code hash bütün `GenesisParams`'ı kapsar: `factory.launchTokenInitCodeHash(params)`. Tuz gönderen adrese bağlıdır; başkası aynı adresi önceden kapatamaz. |
| Koşul sabitlemesi | `LaunchParams.expectedConfigVersion == factory.configVersion()` olmalıdır; sahip arada bir ayarı değiştirdiyse lansman `StaleConfig` ile geri döner. `deadline` geçtiyse `LaunchExpired`. |
| Lansman ücreti | `nativeLaunchFee` (ETH, protokol ücret alıcısına): **0,0005 ETH** (2026-11-25 kararı). Deploy betiği genesis lansmanından sonra ayarlar (`LaunchDeployLib.NATIVE_LAUNCH_FEE`); canlı kurulumda sahip `setNativeLaunchFee` ile uygular. |
| İlk alım | `createLaunchAndBuy`, lansman ve creator'ın ilk alımını aynı işlemde yapar (§4). |
| Kapanış | Tek genel anahtar `setLaunchCreationEnabled(false)`: yeni lansmanları durdurur, mevcut havuzlar dondurulmuş koşullarıyla işlem görmeye devam eder. Swap, claim ve dividend için duraklatma yoktur. |

## 3. Vergiler ve ücret bölüşümü

Oranlar `PERCENTAGE_SCALE = 1e8` ölçeğindedir (`1e6` = %1); hook içinde `RATE_SCALE = 1e24` ile çalışır.

| Konu | Karar |
|---|---|
| Vergi | Creator lansmanda alım ve satım vergisini ayrı seçer; politika sınırları ikisi için de **%1–%10** (`setTaxFeeBounds`). Vergi lansmanda donar. |
| Protokol payı | Her işlemde `protokol = clamp(vergi × %10, %0,2, %1)` hacmin yüzdesi olarak (`protocolTaxShare = 10%`, `minimumProtocolFeeRate = 0,2%`, `maximumProtocolFeeRate = 1%`; taban 2026-11-25'te %0,5'ten %0,2'ye indirildi). Örnek: %1 vergide protokol %0,2, kalan %0,8; %2 vergide %0,2 / %1,8; %5 vergide %0,5 / %4,5; %10 vergide %1 / %9. Vergi tabanın altında olamaz. Canlı kurulumda bu değeri sahip `setProtocolFeeConfiguration` ile uygular; deploy betiğinin sabiti ve SDK'nın referans politikası yeni değeri taşır. |
| Kalanın bölüşümü | `kalan = vergi − protokol`, creator'ın seçtiği dört paya bölünür (toplamları `1e8` olmalı): `creatorAllocationShare`, `burnAllocationShare`, `dividendAllocationShare`, `integratorAllocationShare`. |
| Creator payı | En fazla **7 ücret slotuna** `relativeWeightBps` ağırlıklarıyla bölünür (toplam 10.000; son slot yuvarlama artığını alır). Boş bırakılırsa tek bir %100 creator slotu oluşur (`creatorFeeRecipient`, admin = creator). En fazla bir slot `isCreator`'dır ve creator haklarını izler. |
| Yakım payı | Launch token cinsinden alınır ve `0x000000000000000000000000000000000000dEaD` adına escrow'a yazılır (`BurnTaxCredited`): dolaşımdan kalıcı olarak çıkar. |
| Dividend payı | Lansmanın dividend kontratına gider (§5). Dividend'de o anda pay sahibi yoksa bu kısım protokol alıcısına yönlendirilir (`DividendTaxRedirected`). |
| Entegratör payı | `integratorFeeRecipient`'a. Pay sıfırdan büyükse alıcı zorunludur; alıcı bir kontratsa lansman sırasında 50.000 gazlık bir `launchConsent` çağrısıyla onayı sorulur ve `LAUNCH_REJECTED` dönerse lansman durur. |
| Hangi varlık | Yakım payı dışında her şey quote varlığında (ETH) tahsil edilir; hiçbir ücret zincirde başka varlığa çevrilmez. |
| Nasıl alınır | Swap'in sabitlenen (specified) tarafının ücreti `beforeSwap`'te, diğer tarafınki `afterSwap`'te alınır; exact-input'ta `miktar × oran`, exact-output'ta brüte çevrilerek (yukarı yuvarlanır). Quote tarafındaki ücret PoolManager'da ERC-6909 alacağı olarak doğrudan `FeeEscrow`'a basılır ve alıcılara yazılır; swap sırasında gerçek bir transfer olmaz. Bölüşümde son sıfır olmayan kova yuvarlamayı emer. |
| Kısmi dolum | Vergi uygulanan bir swap'te havuz belirtilen miktarın tamamını doldurmazsa işlem `PartialFillUnsupported` ile geri döner. SwapRouter fiyat sınırını havuzun kenarı yapar. |
| Anti-snipe | Creator lansmanda açar (`antiSnipeEnabled`). Açıksa toplam ücret lansman anında **%99** ile başlar ve **20 saniyede** doğrusal olarak normal vergiye iner: ek pay `(%99 − taraf vergisi) × (20 − geçen) / 20`. Ek pay hem alımda hem satımda uygulanır ve tamamı protokol alıcısına gider (`AntiSnipeFeeCredited`). Pencere boyunca o tarafta **exact-output swap kapalıdır** (`ExactOutputDisabledDuringAntiSnipe`). Muaflar: creator'ın lansman işlemindeki ilk alımı ve Dojang doğrulamalı ödeyenler (§7; Dojang muafiyeti 2026-11-26'dan beri sahip kararıyla kapalı). Muaf olan normal vergiyi öder. |
| Toplam tavan | Vergi + ek pay < `MAX_TOTAL_FEE_RATE` = %99. |
| Önizleme | `factory.previewTaxConfiguration(config)` bir yapılandırmayı politikaya karşı doğrular ve alım/satım oranlarını döner; canlı bir havuz için `hook.effectiveFeeRates(poolId, isBuy)` (oranlar ve exact-output kısıtı). SDK'daki `previewTax`, `sideRates`, `previewSwapFee`, `splitQuoteFee` aynı hesabı birebir yapar. |

## 4. Creator hakları ve meta veri

| Konu | Karar |
|---|---|
| Kayıt | Factory her token için `CreatorRights{originalCreator, currentCreator, pendingCreator, creatorFeeRecipient, poolId, metadataEditable}` tutar. `creator` boş bırakılırsa gönderen adrestir. |
| Devir | İki adım: `proposeCreatorRightsTransfer` → `acceptCreatorRightsTransfer` (iptal: `cancelCreatorRightsTransfer`), ya da `ICreatorRightsReceiver` uygulayan bir kontrata tek adımda `safeTransferCreatorRights`. Devirle creator slotu da yeni creator'a geçer. |
| Ücret alıcısı | O anki creator `setCreatorFeeRecipient` ile değiştirir; sonraki ücretler yeni alıcıya yazılır, birikmiş olan eski alıcıda kalır. |
| Slotlar | Creator dışındaki slotların admin'i kendi slotunun alıcısını ve admin'ini değiştirir (`updateFeeSlotRecipient`, `updateFeeSlotAdmin`). Ağırlıklar donmuştur. |
| X hesabına slot (2026-11-25) | Sitede bir slotun alıcısı bir X hesabı olabilir (lansman başına en çok bir X hesabı; diğer alıcılar cüzdan adresidir): handle'ın kalıcı X kimliği için Privy'de bulunan ya da önceden oluşturulan gömülü cüzdan slotun hem alıcısı hem admin'i olur. Kontrat değişmez. Alıcı creator payının tamamını alabilir (o zaman lansmanı yapanın slotu olmaz; slot ağırlığı sıfır olamaz) ve lansmanı yapan creator haklarını da ona verebilir: `creator` ve `creatorFeeRecipient` o cüzdan olur, slotu creator slotudur, lansmanı yapan cüzdanda hiçbir yetki kalmaz. İlk alım yine yapılabilir: token'ları işlemi gönderen cüzdana gider (`LaunchBuyAdapterBase`), creator'a değil. Hesap sahibine sorulmaz; token sayfası bunu açıkça yazar (hesap token'ı oluşturmadı, ücret alması ya da hak sahibi olması onay değildir). Token sayfası bir cüzdanı yalnızca handle'ıyla aranmış olduğu için bir X hesabıyla gösterir; cüzdandan geriye doğru hesap aranmaz (X ile giriş yapmış bir kullanıcının cüzdanı böylece açığa çıkmaz). Sahip X ile girip ücreti kendi gas'ıyla çeker: bu akışta gas hediyesi yoktur. Güven varsayımı: cüzdan-hesap eşleşmesi Privy'ye ve bizim Privy uygulamamıza dayanır (mainnet öncesi yeniden değerlendirilir; slot admin'i değiştirilebildiği için zincir üstü bir talep kaydına geçiş mümkündür). |
| Meta veri | Ad, sembol, `contractURI` ve sınırsız anahtar/değer çifti (`metadataKeys`/`metadataValues`, ör. `logo`) zincir üstünde token'dadır. Creator lansmanda `metadataEditable` seçtiyse o anki creator bunları factory üzerinden değiştirebilir (`updateTokenName`, `updateTokenSymbol`, `updateTokenContractURI`, `updateTokenExtraMetadata`); seçmediyse hiç kimse değiştiremez. |
| Duyurular | O anki creator `AnnouncementRegistry.postAnnouncement(token, id, açıklama, uri)` ile duyuru olayı yayımlar; zincirde yalnızca olay olarak durur. |
| Ödeme yolu | Bütün alıcılar (creator slotları, entegratör, protokol, dividend) escrow'dan çeker: `FeeEscrow.claimFor(alıcı, varlık)` herkes tarafından tetiklenebilir ve parayı her zaman alıcıya öder; `claimTo(varlık, hedef)` alıcının kendi bakiyesini başka adrese yollar. Ödeyemeyen bir alıcı kimseyi bloklamaz. |

## 5. Dividend'ler

| Konu | Karar |
|---|---|
| Açma | `dividendAllocationShare > 0` ise lansmanda o tokena ait bir dividend klonu (`DividendDeployer`, EIP-1167) kurulur ve token'a kalıcı bağlanır. |
| Pay | Her transfer holder'ın payını günceller. `minimumDividendHolding` altındaki bakiye pay almaz; bu eşik creator'ın seçimidir, politika tabanı 10.000 token (`1e22`), üst sınır arz. Factory'nin varsayılan hariç tutma listesindeki adresler (≤ 64) ve lansmana özel hariç tutulanlar pay almaz. |
| Birikim | Hook dividend payını escrow'a yazar ve kontrata bildirir (`notifyDividendFee`); kontrat çekim sırasında kendi escrow bakiyesini çeker. |
| Ödül varlığı | Quote bir ERC-20 ise o varlık. Quote ETH ise ödül WETH'tir (`0x4200…0006`): `withdrawDividends()` ödemeyi ETH'ye açar; toplu çekim `DividendClaimHelper.claimDividends([{token, unwrapWrappedNative}])` (en fazla 64 lansman) her giriş için açma tercihini alır. |
| Okuma | `withdrawableDividendOf(holder)`, `accumulativeDividendOf(holder)`. |
| Yönetim | Sahip ya da `creatorAdmin` canlı bir lansmanda hariç tutma (`setLaunchDividendExclusions`), holder başına alıcı (`setLaunchDividendReceiver`), pay yenileme (`refreshLaunchDividendShares`) ve `emergencyWithdrawDividendAssets` yapabilir. Sonuncusu dividend kontratındaki varlığı çekebilir, ödenmemiş karşılığı da (kayıtlı haklar değişmez, karşılıksız kalabilir). |

## 6. Admin

Factory `Ownable2Step`'tir. Deploy sonunda sahiplik admin'e devredilir; admin `acceptOwnership` çağırana kadar sahip
deployer'dır. Aşağıdaki her factory ayarı `configVersion`'ı artırır (quote tick güncellemeleri hariç) ve yalnızca
yeni lansmanları etkiler.

| Ayar | Kim | Etki |
|---|---|---|
| `registerQuote(quote, tick)` / `batchRegisterQuotes` / `unregisterQuote` / `batchUnregisterQuotes` | Sahip | Kabul edilen quote varlıkları ve açılış tick'leri. Kaldırma yeni lansmanları durdurur. |
| `setQuoteStartTick(quote, tick, expectedRevision)` / `batchSetQuoteStartTicks` | Sahip ya da `priceUpdater` | Açılış tick'i; iyimser revizyon kontrolüyle (`StaleQuoteRevision`). `configVersion`'ı artırmaz. |
| `setPriceUpdater` | Sahip | Tick'leri güncelleyebilen tek ek adres (testnet'te yok). |
| `setLaunchCreationEnabled` | Sahip | Genel lansman anahtarı; açarken bütün bağlantıları yeniden doğrular. |
| `setLaunchSupply` | Sahip | Yeni token'ların arzı (1e24–1e30). |
| `setTickSpacing` | Sahip | Havuz tick spacing'i (1–16384; bantlar ve tick'ler hizalı olmalı). |
| `setBandTemplate` | Sahip | Tek taraflı likidite bant şablonu (≤ 10 bant, paylar 10.000). |
| `setTaxPolicy`, `setTaxFeeBounds`, `setProtocolFeeConfiguration`, `setAntiSnipeConfiguration`, `setMinimumDividendHoldingRequirement` | Sahip | Creator'ların uyması gereken politika (bugün: vergi %1–%10; protokol %10, %0,2–%1; anti-snipe %99, 20 sn; dividend tabanı 1e22). Protokol ücret alıcısı da burada (`protocolFeeRecipient` = hazine). |
| `setNativeLaunchFee` | Sahip | Lansman başına ETH ücreti (0,0005 ETH). |
| `setAnnouncementRegistry` | Sahip | Bir kez ayarlanır. |
| `setLaunchBuyAdapter` | Sahip | İlk alım adaptörü (0 = `createLaunchAndBuy` kapalı). |
| `setDefaultDividendExclusion` | Sahip | Yeni dividend kontratlarında varsayılan hariç tutulanlar (≤ 64). |
| `transferCreatorAdmin` / `acceptCreatorAdmin` / `cancelCreatorAdminTransfer` / `revokeCreatorAdmin` | Sahip | Dividend yönetimini paylaşan ikinci rol (§5). |
| `hook.setDojangGate(gate)` | Factory sahibi | Hook'un ve factory'nin danıştığı DojangGate (0 = iki Dojang özelliği de kapalı). Ballast eklemesi. |
| `DojangGate.setDojang(dojang, attesters)` / `setSwapRouter` / `setCreatorsMustBeVerified` | Factory sahibi | Dojang adresi ve attester'lar (≤ 8), muafiyet için güvenilen router, yalnızca doğrulanmış creator'lar anahtarı. Pencerede olan canlı lansmanları da hemen etkiler. |
| `renounceOwnership` | Sahip | Ancak creatorAdmin, bekleyen creatorAdmin, ilk alım adaptörü ve priceUpdater boşken ve lansman kapalıyken. |

**Havuz başına donan:** vergi yapılandırması, o anki protokol ücret yapılandırması (alıcı dahil), anti-snipe
yapılandırması ve açık/kapalı seçimi, slot ağırlıkları, havuz anahtarı ve tick spacing, yerleştirilen likidite, arz,
dividend bağlantısı ve eşiği, `metadataEditable`. Zamanla değişebilenler yalnızca creator, creator ücret alıcısı ve
slot alıcıları/admin'leridir.

**Cüzdanlar (karar 2026-11-26):** Mainnet'te Safe ya da çoklu imza kullanılmaz. Geçişte deployer, sahip (owner),
hazine, keeper ve bot cüzdanlarının hepsi yenileriyle değiştirilir; sahip ve hazine tek imzalı, yeni cüzdanlardır.
Sahip anahtarı sunucuda durmaz (mümkünse donanım cüzdanı); sunucuda yalnızca keeper'ın ve botun az bakiyeli
anahtarları durur. Kurulum adımları: MAINNET.md.

**Pair eklemek ve çıkarmak (2026-11-28; kod değişikliği, deploy ve yeniden indeksleme gerekmez):**

1. *Kaydetme (sahip).* Admin paneli (`/admin` → Quotes) satır başına bir varlık alır (adres, USD fiyatı, açılış
   market cap'i; market cap boşsa kartın üstündeki hedef). Satırlar adrese göre sıralanıp tek bir
   `batchRegisterQuotes` ile gönderilir (tek satır: `registerQuote`). Varlık `quoteConfig`'e ve indexer'ın `/quotes`'una
   girer, lansman formunun pair seçicisinde görünür. Önce "Quote politikası" (§9) kontrol edilir.
2. *Fiyat kaynağı (indexer).* ETH, WETH ve Ballast'ta çıkmış token'lar kendiliğinden fiyatlanır. Başka bir varlık için
   indexer'ın `QUOTE_PRICES` ortam değişkenine bir giriş eklenir (`{"<adres>":{"kind":"usd"}}`; türler `eth`, `usd`,
   `fixed`, `v4pool`, kod içi bir varsayılanı kapatmak için `none`) ve indexer yeniden başlatılır. Ortam değeri
   Ponder'ın build kimliğine girmez: yeniden başlatma yeter, yeniden indeksleme olmaz. Hatalı JSON ya da giriş loglanır
   ve yok sayılır, indexer düşmez. **Kural:** kaynak pair'in ilk lansmanından önce verilir; kaynaktan önce indekslenen
   işlemlerin ETH değeri bir sonraki yeniden indekslemeye kadar 0 kalır (API'nin canlı değerleri, `/quotes` dahil,
   yeni kaynağı hemen kullanır).
3. *Güncel tutma (keeper).* Keeper her döngüde `/quotes`'taki bütün kayıtlı quote'ları alır, her birini zincirde
   `quoteConfig`/`quoteRevision` ile doğrular, USD fiyatını bulur (ETH/WETH: ETH/USD; diğerleri: indexer'ın
   `ethPerUnitWei` × ETH/USD; `fixedUsd` ayarı: sabit) ve banttan çıkanların hepsini tek bir
   `batchSetQuoteStartTicks` ile yazar. Yeni bir pair için keeper'da ayar gerekmez; ayrı hedef ya da sabit fiyat
   istenirse `KEEPER_QUOTE_OVERRIDES`. Ayrıntı: `apps/keeper/README.md`.
4. *Elle düzeltme.* Panelde seçili (ya da bütün) kayıtlı quote'lar canlı fiyatlarından hedefe tek
   `batchSetQuoteStartTicks` ile çekilir ("Reprice"; sahip ya da `priceUpdater`). Tek quote için satır işlemleri durur.
5. *Çıkarma (sahip).* Panelde quote'lar işaretlenir, tek onayla `batchUnregisterQuotes` (tek quote: `unregisterQuote`).
   Yeni lansmanlar o varlıkla açılamaz; var olan havuzlar pair'ini korur ve işlem görmeye devam eder, escrow'daki
   ücretler çekilebilir kalır. Keeper kaydı kalkan quote'a dokunmaz (uyarı vermez). `QUOTE_PRICES` girişi kalabilir:
   eski havuzların değerleri onunla hesaplanmaya devam eder.

**Sahibin canlı havuzlara dokunan yetkileri:** DojangGate ayarları (anti-snipe penceresindeki muafiyet), dividend
yönetimi (§5). Sahip escrow'daki bakiyelere, kilitli likiditeye ve havuzların vergisine dokunamaz. Upgrade yoktur
(dividend klonları sabit bir implementasyona işaret eder; `LaunchOperations` statik bağlıdır).

## 7. GIWA'ya özgü

| Konu | Karar |
|---|---|
| Dojang muafiyeti | Anti-snipe penceresinde ödeyen cüzdan Dojang doğrulamalıysa ek pay yerine normal vergi öder. Ödeyeni yalnızca bizim SwapRouter'ımız bildirir: router `hookData`'nın ilk kelimesine `msg.sender`'ı kendisi yazar, `DojangGate.surchargeExempt(sender, hookData)` bu kelimeye yalnızca gönderen `swapRouter` ise inanır. Başka router'larla gelen swap'ler muaf olmaz. **Bugün kapalı** (aşağıdaki karar). |
| Dojang muafiyeti kapalı (karar 2026-11-26) | Sahip muafiyeti bilerek kapattı: DojangGate'in güvenilen router'ı GIWA Sepolia'da blok 42042260'ta `0x0` yapıldı, böylece hiçbir swap Dojang ile muaf olmaz ve pencere içindeki her alıcı ek payı öder. Creator'ın lansman işlemindeki ilk alımı yine muaftır (hook'un kendi kuralı, DojangGate'ten bağımsız). Sahip istediğinde `DojangGate.setSwapRouter(<SwapRouter>)` ile geri açar; ayar canlı lansmanları da hemen etkiler. Doğrulanmış creator kapısı bu karardan etkilenmez (zaten kapalı). |
| Doğrulanmış creator kapısı | İsteğe bağlı, varsayılan kapalı: `setCreatorsMustBeVerified(true)` iken factory lansmanı gönderen adresi (`msg.sender`) `checkCreator` ile denetler (`CreatorNotVerified`). Açmak için Dojang ve en az bir attester ayarlı olmalı. |
| Dojang çağrısı | Her attester için gaz sınırlı (100.000) bir `staticcall`; Dojang yanıt vermezse ya da bozulursa cüzdan doğrulanmamış sayılır. Bozuk bir Dojang alımı durduramaz, yalnızca pencere içindeki alıcıya ek payı ödetir. Dojang ayarlı değilse kimse muaf değildir (port edilen paketin kendi davranışı). |
| Bağlantı | Hook ve factory, DojangGate'e `script/dojang-integration.patch` ile bağlanır (`LaunchHook.dojangGate` + `setDojangGate`, `_exempt`; `LaunchFactory._beforeCreateLaunch` içinde `checkCreator`). Deploy betiği patch'i algılar (`dojangWired`); üretim zincirinde patch'siz kurulumu reddeder. `contracts/deployments/launchpad/91342.json`'daki `dojangWired: true` yalnızca kurulum anında patch'in uygulanmış olduğunu söyler; muafiyetin açık olduğunu göstermez: muafiyet ayrıca DojangGate'te bir router'a bağlıdır ve bugün o router `0x0`'dır. Zincirdeki durumu `DojangGate.swapRouter()` söyler. |
| BALLAST genesis | İlk lansman BALLAST'tır ve deploy betiğinin içinde olur. Creator ve creator ücret alıcısı hazinedir; alım ve satım vergisi %1 (politika tabanı), kalanın tamamı creator payı (yakım, dividend, entegratör yok), anti-snipe açık, meta veri değiştirilemez, logo `logo` anahtarında. Hazine aynı zamanda protokol ücret alıcısı olduğu için BALLAST işlemlerinin vergisinin tamamı hazineye gider. Her token gibi `0xcccc` ile biter. `LAUNCH_ENABLED=false` ile kurulursa genesis'ten sonra lansman kapatılır. |
| Quote'lar | Önce yalnızca ETH. BALLAST'ın piyasası oluşunca sahip onu `registerQuote(BALLAST, tick)` ile ikinci quote olarak ekler; o zaman BALLAST'la eşleşen lansmanların ücretleri ve dividend'leri BALLAST cinsindendir. |
| Swap | Site swap'leri `SwapRouter` ile yapar (tek havuz, exact-input ve exact-output, ETH ya da ERC-20, slippage sınırı, son tarih). Ucuz ve sahipsizdir; ayrıca bir swap arayüzüne yönlendirme planı (eski MAINNET.md §8) kaldırıldı. |

## 8. Güvenlik ve denetim

**Durum:** kontrat çekirdeği MIT lisanslı, üretimde kanıtlanmış bir modelin uyarlamasıdır ve mekanikleri değişmemiştir. Bizim
değiştirdiklerimiz: v4 sürüm uyarlamaları (`PoolOperation` tipleri, import yolları), `LiquidityAmounts`'un
v4-periphery'den (MIT) alınması, `CurrencySettler`'ın kopyalanması (ayrıntı: `contracts/src/launchpad/README.md`),
yeni `SwapRouter` ve `LaunchBuyAdapter`, `DojangGate` ve onu bağlayan patch, deploy betiği. **v2 için denetim turu
henüz yapılmadı.** Dar tarama (2026-11-23, üç bağımsız `fable` ajanı, `contracts/.solidity-auditor/runs/20261123-narrow-v2/`): A router + adaptör (bulgu yok, 20 PoC), B Dojang entegrasyonu (bulgu yok, 18 PoC; Dojang gaz tavanı sahip-ayarlı yapıldı), C port sapmaları + deploy betiği (27/27 dosya anlamsal olarak birebir; bir orta bulgu: salt madencisinin bellek maliyeti, sabit-bellekli döngüyle giderildi). PoC testleri `contracts/test/audit/` altında pakete dahil. Port edilen kodun da bizim eklemelerimizin de bağımsız bir denetimi yok; mainnet öncesi şarttır.
Eski modelin tarama kayıtları v2 kodu için geçerli değildir.

| Katman | Durum |
|---|---|
| Kontrat testleri | `contracts/test/launchpad` (birim ve fuzz; SDK'nın ücret matematiği kontratlarla birebir karşılaştırılır). Sayılar denetim turuyla birlikte buraya yazılacak. |
| Indexer API | Yalnızca GET REST; `/sql` ve `/graphql` kapalı; veritabanına giden (önbellekte olmayan) istekler IP başına dakikada 1200 (Cloudflare'den gelende `cf-connecting-ip`, doğrudan gelende bağlanan adres: `clientAddress`); listeler sınırlı, girdiler doğrulanır; CORS her zaman `*` (veri herkese açık; `ALLOWED_ORIGINS` kaldırıldı, Ponder zaten `*` ile sarıyordu); yanıtlar kanonik anahtarla, girdi ve bayt sınırlı LRU önbellekte (2–60 sn); Ponder'ın `/metrics`, `/status`, `/ready`'si dışarıdan kapalı: Cloudflare WAF kuralı ve proxy'den gelen isteğe 404 veren Ponder yaması (`patches/`). |
| Web | CSP, `X-Frame-Options: DENY`, HSTS, nosniff; yükleme uçları aynı kökenden, hız sınırlı, dosya imzası kontrollü; `PINATA_JWT` yalnızca sunucuda. |
| Sunucu | Paylaşımlı Hetzner sunucusunda Coolify compose kaynağı; imajlara yalnızca ilgili paketler girer; konteynerler root olmayan kullanıcıyla ve bellek sınırıyla; host portu yok; 80/443 Cloudflare üzerinden. Sunucuda yalnızca iki az bakiyeli anahtar durur: botun (`XBOT_PRIVATE_KEY`; günlük harcama sınırı ve asgari bakiye duraklaması) ve keeper'ın (`KEEPER_PRIVATE_KEY`, yalnızca `priceUpdater`). Sahip ve hazine anahtarları sunucuda yoktur. Bot ile site arasındaki iç uç `XBOT_INTERNAL_TOKEN` ile korunur. Önerilen sahip adımları (origin'i Cloudflare aralıklarına kısmak, servis başına Postgres rolü): `deploy/coolify/README.md`. |

## 9. Açık konular

| Konu | Durum |
|---|---|
| Denetim | v2'nin tam bir taraması ve bağımsız denetimi yapılmadı (§8). Kod dondurulup denetlenen commit etiketlenmeden mainnet yok. |
| Fiyat güncelleyici | Quote'ların açılış tick'i fiyatla eskir; testnet'te `priceUpdater` yok, tick'i sahip admin panelinden günceller. Mainnet kararı (2026-11-23): yalnızca tick yazma yetkisi olan ayrı anahtarlı bir keeper, `expectedRevision` ile. Kod yazıldı (`apps/keeper`, 2026-11-26); 2026-11-28'den beri yalnızca ETH'yi değil bütün kayıtlı quote'ları tutar (indexer'ın `/quotes`'u + zincirde doğrulama, banttan çıkanlar tek `batchSetQuoteStartTicks`'te, §6 "Pair eklemek ve çıkarmak"). İmajı CI'da derlenir (`ballast-keeper`), compose'ta `keeper` profiliyle açılır (128 MB, veritabanı ve port yok, varsayılan dry run). Anahtarsız deneme: `INDEXER_URL=… pnpm --filter @ballast/keeper plan` neyi yazacağını gösterir, hiçbir şey göndermez. Açmak: sahip `setPriceUpdater(<keeper>)`; adımlar `deploy/coolify/README.md`. MAINNET.md §4. |
| Tick ve config versiyonu | Tick güncellemesi `configVersion`'ı artırmaz: bir lansman, okunduğu andan farklı bir açılış fiyatıyla açılabilir. Site ve entegrasyonlar tick'i gönderimden hemen önce yeniden okumalı. |
| Pair'ler (2026-11-25) | ETH ve ikinci pair olarak BALLAST (zincirde bugün kayıtlı tek quote ETH; BALLAST sahip `registerQuote` ile ekleyince açılır). Yeni pair'ler mainnet ile birlikte eklenir. Uzun vadeli hedef başka varlıklarla ve sepetlerle eşleşen token'lar. Kontrat (`registerQuote`) ve lansman formu yeni bir quote'a hazır; indexer'da her quote'un fiyat kaynağı ayardır (`apps/indexer/src/quotes.ts`: ETH/WETH 1:1 ve Ballast lansmanları kendiliğinden; `eth`, `usd`, `fixed`, `v4pool` kod içi varsayılan ya da 2026-11-28'den beri `QUOTE_PRICES` ortam değişkeniyle, yeniden indekslemesiz; adımlar §6 "Pair eklemek ve çıkarmak"). USDC (2026-11-28): testnet'te Circle'ın USDC'si yok; GIWA Sepolia'nın ortak test token'ı "USD Coin (Mock)" (`0x0491d01B7baA35ACFD321ba73A2D4c713faE3865`, 6 decimals, herkes `drip()` ile 10.000 alır) `usd` kaynağıyla fiyatlanır; sahip admin panelinden USD fiyatı 1 ve ETH pair'iyle aynı açılış market cap'iyle kaydeder. Dolar cinsinden açılış market cap'i ETH'yle oynamaz; keeper yine de onu da tutar (hedef değişirse ya da sabit kalmazsa). Mainnet'te gerçek USDC adresi girilir. Lansman formundaki pair seçici (`components/PairPicker.tsx`, 2026-11-28): kayıtlı pair'ler kategori, arama, dolar fiyatı, "No token supply" uyarısı ve piyasa detaylarıyla; kategori, ad ve fiyatlama türü `apps/web/lib/pairs.ts`'te (bir stablecoin ya da hisse token'ı kaydedilince oraya da bir satır yazılır; yazılmayan ETH/BALLAST/diğer kurala göre yerleşir), site USD'yi `/quotes`'taki `ethPerUnitWei`'den hesaplar. Kaynağı olmayan bir quote'un ETH eşdeğeri 0 görünür (sıralama ve toplamlar). |
| Quote politikası | Yeni bir quote eklenmeden önce: fee-on-transfer, rebase eden ve transferi kısıtlı (izin listeli) token'lar kabul edilmez ya da PoolManager, FeeEscrow ve Dividend kontratlarının izinli olduğu doğrulanır; açılış tick'i fiyatla eskidiği için fiyatı oynak bir quote keeper'sız eklenmez (aşağıda "Fiyat güncelleyici"). |
| WETH ve dividend | ETH ile eşleşen lansmanlarda dividend ödülü WETH'tir; `withdrawDividends` ETH'ye açar. ETH alamayan bir kontrat holder `withdrawDividendsFor(holder, false)` ya da helper'da `unwrapWrappedNative: false` kullanmalı. |
| Dojang patch'i | `script/dojang-integration.patch` kaynağa uygulandı (hook'ta `dojangGate`, factory'de `checkCreator`). Muafiyetin ve creator kapısının testleri denetim turundan önce tamamlanmalı; SDK ABI'leri `gen:abis` ile yeniden üretilmeli. Deploy JSON'undaki `dojangWired` yalnızca patch'in kurulumda uygulandığını gösterir, muafiyetin çalıştığını değil (muafiyet bugün kapalı, §7). |
| Mainnet deploy provası | `scripts/deploy-launchpad-mainnet.sh` v2 için yeniden yazıldı; mainnet'te Safe kullanılmayacağı için (§6, karar 2026-11-26) prova yeni tek imzalı cüzdanlarla yapılacak (MAINNET.md). |
| `hookData`'sız router'lar | Bir router `hookData` göndermezse `Trade.comment` boştur ve ödeyen Dojang muafiyeti alamaz; işlemin kaydı yine `tx.from` ile tutulur (indexer `trade.trader`). Akıllı cüzdan / relayer işlemlerinde `tx.from` gerçek kullanıcı olmayabilir. |
| Testnet PoolManager'ı | Testnet'teki PoolManager'ın sahibi admin'dir ve v4 protokol ücretini açabilir; mainnet'te resmi PoolManager kullanılacak. |
| Mainnet öncesi | GIWA mainnet, resmi Uniswap v4 ya da lisans izni, mainnet Dojang'ı, denetim, hukuki inceleme, geçişte bütün cüzdanların yenilenmesi (sahip ve hazine yeni tek imzalı cüzdanlar, sahip anahtarı sunucu dışında; §6): [MAINNET.md](MAINNET.md). |
| Tek compose, iki ağ (B3, kapandı 2026-11-26) | `deploy/coolify/docker-compose.yml` ağı değişkenlerden alır (`LAUNCHPAD_NETWORK`, `GIWA_CHAIN_ID`, `GIWA_RPC_URL`, `GIWA_EXPLORER_URL`, botun ve keeper'ın RPC'si); hiçbiri girilmezse GIWA Sepolia. Keeper servisi `keeper` profilinin arkasında. |
| CI'da ağ seçimi (B4, kapandı 2026-11-26) | Her push tek ağ için derler: Actions değişkenleri hangi ağı söylüyorsa. Mainnet derlemesi bütün mainnet değişkenleri ve açık bir `COOLIFY_SERVICE_UUID` olmadan durur. İki varyant derlenmez (iki yığın sunucuya sığmaz). Mainnet günü sırası: `deploy/coolify/README.md`. |
| Bot harcama sınırı ve ağ ayrımı (B13, kapandı 2026-11-26) | Günlük bütçe (`XBOT_DAILY_BUDGET_WEI`, 0,1 ETH: lansman ücreti + gaz hediyesi) ve asgari bakiye duraklaması (`XBOT_MIN_BALANCE_WEI`, 0,0015 ETH); `x_launches` satırları ve `xbot_state` anahtarları zincir kimliğine göre ayrı. Testnet botu mainnet botundan önce kapatılır (aynı X hesabı). |
| Site ↔ bot sırrı (A11, kapandı 2026-11-26) | `XBOT_INTERNAL_TOKEN` ayarlıyken botun `/x/resolve` ve `/x/accounts` uçları bearer token ister; X'e giden handle aramaları saatte 600 toplam, ziyaretçi başına 20. |
| Yük (C1, 2026-11-26) | Yerel ölçüm, CDN'siz: 1.000 ziyaretçi = 1.354 istek/sn, 0 hata, p99 4,4 ms, tek çekirdeğin ~%10'u, veritabanına ~13 sorgu/sn; 3.000 ziyaretçi = 4.019 istek/sn, p99 6,9 ms. Ayrıntı ve koşullar: ARCHITECTURE.md "Zincir okuma ve önbellek". Açık: Cloudflare Cache Rule (bugün `DYNAMIC`), origin'i Cloudflare aralıklarına kısmak (sahip), web SSR yük testi, tarayıcıda yeniden ölçüm. |
