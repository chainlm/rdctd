# Sunucu kurulumu (Coolify)

Site, API, iki indexer yuvası (`indexer-blue`, `indexer-green`), X lansman botu (aynı süreçte salt okunur monitör ve
airdrop puan işi), (profille açılan) keeper ve kendi Postgres'i Coolify'da tek bir **Service** olarak çalışır (Docker Compose, `docker-compose.yml`; uuid
`i7y0nafvwipol8td3jyuvrpb`, konteynerler `<servis>-i7y0nafvwipol8td3jyuvrpb`, etiket `coolify.type=service`). Aynı
sunucudaki Bootr ise bir *Application*'dır; Service'in "Redeploy" düğmesi yoktur.

Yayın zinciri elle adım içermez: `main`'e push → `ci` (SDK/bot testleri, typecheck; kontratlar ayrı `contracts` iş
akışında, yalnızca `contracts/` değişince) ve `images` yan yana (web runner'da derlenir ve Next önbelleği koşular
arasında saklanır, imajı yalnızca çıktıyı taşır; GHCR'ye `ghcr.io/dnebayis/ballast-indexer`, `-web`, `-xbot`, `-keeper`;
`src-<kaynak hash>` ve `sha-<commit>` etiketleri) → `ci` aynı commit için geçince imajlar `main` olur (indexer ayrıca
`idx-<indexing id>`) → `rollout.sh` Coolify API'siyle konteynerleri **tek tek** yeniler (gerekirse önce indexer yuvası
değişimi, aşağıda "Indexer: mavi/yeşil") → canlı API'nin ve sitenin beklenen kaynağı bildirmesi (`/lag` ve
`/api/build` → `source`). `ci`'si kırmızı bir commit `main` olmaz. Yalnızca kaynağı değişen servisin imajı derlenir;
diğerleri registry'deki `src-` imajına yeniden etiketlenir. Sunucu yalnızca çeker, hiçbir şey derlemez. Postgres
yayında yeniden başlatılmaz.

## Bir kez yapılacaklar (sahip)

1. **GHCR paketleri herkese açık** (`ballast-indexer`, `-web`, `-xbot`, `-keeper`; GitHub → Packages → Package settings →
   Change visibility). Kodun derlenmiş hâli görünür olur, sır yoktur.
2. **Actions değişkenleri** (depo → Settings → Secrets and variables → Actions → **Variables**; gizli değiller):
   `NEXT_PUBLIC_PINATA_GATEWAY=<pinata gateway alan adı>`, varsa `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`; X ile giriş için
   `NEXT_PUBLIC_PRIVY_APP_ID` (Privy App ID) ve `NEXT_PUBLIC_X_BOT_HANDLE=LaunchBL`.
   `NEXT_PUBLIC_INDEXER_URL` ve `NEXT_PUBLIC_SITE_URL` boşsa `https://api.ballast.exchange` / `https://ballast.exchange`
   varsayılır. `NEXT_PUBLIC_RPC_FALLBACKS` (virgüllü, yalnızca herkese açık RPC'ler: bu değer her ziyaretçiye gider,
   ücretli anahtar konmaz) ve `NEXT_PUBLIC_L1_RPC_URL` da buradadır. Web imajı tek bir ağ için derlenir: bu değişkenler
   hangi ağı söylüyorsa o (boşken GIWA Sepolia). Ağ değişimi aşağıda "Mainnet'e geçiş".
3. **Coolify'da proje → kaynak → Docker Compose**, içerik `deploy/coolify/docker-compose.yml`. Coolify dosyanın
   kendisini değil kendi **kopyasını** saklar. Kopyayı yayın kendisi eşitler: `rollout.sh`'ın 0. adımı servisin
   kopyasını okur (`GET /api/v1/services/<uuid>`), depodaki dosyadan farklıysa (satır sonu boşlukları hariç) onu yazar
   (`PATCH /api/v1/services/<uuid>`, `docker_compose_raw` base64) ve ardından `api`, `web`, `xbot`'u yeniden kaldırır
   (compose yalnızca tanımı değişen konteyneri yeniden yaratır). `images` iş akışı yalnızca compose dosyası değişince
   de çalışır. Elle yapıştırma (Edit Compose File → Save; Restart'a basılmaz) yalnızca ilk kurulumda ve yedek yoldur:
   Coolify'ın API'si compose yazmak için **team-admin** yetkili bir token ister; `COOLIFY_TOKEN`'ın yetkisi yetmezse
   yayın bir uyarı yazar (`::warning::the token may not update the service's compose`) ve Coolify'ın eski kopyasıyla
   sürer. O zaman sahip bir kez token'a team-admin yetkisi verir ya da içeriği bir kez yapıştırır. 2026-11-29'da
   eklenenler: xbot'a monitör (`ALERT_WEBHOOK_URL`, `MONITOR_*`) ve airdrop puan işi (`POINTS_*`), web'e
   `POINTS_ADMIN_TOKEN` (aşağıda "İzleme" ve "Airdrop puanları"). Gizli değerleri (ortam değişkenleri) sahip yine
   Coolify'a kendisi girer; compose eşitlemesi değer girmez. Ortam değişkenleri:
   `POSTGRES_PASSWORD`, `PINATA_JWT`, ve bot için `X_CONSUMER_KEY`, `X_CONSUMER_SECRET`, `X_ACCESS_TOKEN`,
   `X_ACCESS_TOKEN_SECRET`, `ANTHROPIC_API_KEY`, `PRIVY_APP_ID`, `PRIVY_APP_SECRET`, `XBOT_PRIVATE_KEY` (hepsi gizli,
   sahip girer); botu açmak için `XBOT_ENABLED=1`, gerçek işlem için `XBOT_DRY_RUN=0` (önce `1` ile dene; `PINATA_JWT` gateway ile aynı Pinata
   hesabından olmalı, yoksa gateway yüklenen logoları vermez); isteğe bağlı `IMAGE_TAG`,
   `GIWA_SEPOLIA_RPC_URL` ve aşağıdaki tablodakiler. Site, "ücreti bir X hesabına ver" için botun iç portuna `XBOT_URL`
   ile ulaşır (`http://xbot:8080`, compose'ta yazılı). Bu özellik bot açıkken (`XBOT_ENABLED=1`) çalışır. Önerilen:
   `XBOT_INTERNAL_TOKEN` (ör. `openssl rand -hex 32`); tek değişkendir, compose onu hem web'e hem bota verir ve bot
   `POST /x/resolve` ile `/x/accounts`'u yalnızca `Authorization: Bearer <token>` ile cevaplar (yoksa 401). Boş bırakılırsa
   eski davranış sürer (compose ağındaki her konteyner bu uçlara ulaşır). Sunucuda zincire yazan iki servis vardır: bot
   (`XBOT_PRIVATE_KEY`) ve profille açılan keeper (`KEEPER_PRIVATE_KEY`); ikisi de az bakiyeli ayrı cüzdanlardır.
4. **Alan adları** (kaynağın servis ayarlarında, "Add domain"): `web` → `ballast.exchange` ve `www.ballast.exchange`
   (port 3000), `api` → `api.ballast.exchange` (port 42069; eski `indexer` servisi artık yok). Indexer yuvalarına ve
   Postgres'e alan adı yok, host portu yok.
5. **DNS** Cloudflare'de (nameserver'lar Cloudflare'e taşındı): `A ballast.exchange → 77.42.90.52`, `CNAME www` ve
   `CNAME api → ballast.exchange`, üçü de Proxied. Sunucunun Hetzner firewall'unda 80/443 herkese açık ve öyle kalır:
   firewall aynı sunucudaki Bootr'la ortak, BALLAST için değiştirilmez. Doğrudan IP'ye gelen isteklere karşı önlemler
   servislerin kendi içinde (aşağıda "Güvenlik adımları"). Sertifikaları Coolify'ın proxy'si alır. Cloudflare → Analytics → Web Analytics bu site için kapalı (sitede
   analitik betiği yok).
6. **Otomatik yayın** (panel Coolify 4.7.6): `images` iş akışının `deploy` işi `deploy/coolify/rollout.sh`'ı çalıştırır.
   Betik bütün servisi değil, tek tek konteynerleri yeniler: `POST
   https://coolify.bootr.fun/api/v1/services/i7y0nafvwipol8td3jyuvrpb/applications/<konteyner uuid>/start?latest=true`
   (yalnızca o servisin imajını çeker ve `docker compose up -d --no-deps <servis>`; Postgres ve diğerleri çalışmaya
   devam eder), yuva değişiminde `PATCH .../services/<uuid>/envs` ile `INDEXER_<YUVA>_TAG` / `_ON` yazar ve eski yuvayı
   `.../applications/<uuid>/stop` ile durdurur. Service'in deploy webhook'u kullanılmaz (imaj çekmez); panelde
   **"Restart current version"** da yeni `:main`'i almaz. Gereken tek secret Coolify → Keys & Tokens → API Tokens'tan
   bir token: GitHub'a **secret** olarak `COOLIFY_TOKEN` (depo → Settings → Secrets and variables → Actions →
   **Secrets**). Token **read, write ve deploy** yetkili olmalı (konteyner listesini okur, değişken yazar, konteyner
   başlatır); yetkisi eksikse iş 401/403 ile kırmızıya düşer. Compose kopyasını da yazabilmesi için (3. madde) token
   team-admin olmalı; değilse yalnızca o adım uyarıyla atlanır. Panel adresi ve uuid değişirse Actions **Variables**'ta
   `COOLIFY_URL` ve `COOLIFY_SERVICE_UUID` ile verilir. Eski `COOLIFY_WEBHOOK_URL` secret'ı artık kullanılmıyor;
   silinebilir. Token girilmezse imajlar yine üretilip `main` / `idx-` etiketlenir, iş elle yayını söyler. Hiçbir şey
   değişmediyse (API, site, bot, keeper aynı kaynakta, indexing id aynı) iş hiçbir konteynere dokunmaz. İşin kontrol
   ettiği API ve site adresi `NEXT_PUBLIC_INDEXER_URL` / `NEXT_PUBLIC_SITE_URL`'dir (web imajının derlendiği
   değişkenlerin aynısı), servis uuid'i `COOLIFY_SERVICE_UUID`. Betiğin 0. adımı compose kopyasını da eşitler
   (3. madde). Yayınlar sıraya girer, yarıda kesilmez: bir yuva
   değişimi (en çok bir saat) sürerken gelen push'un yayını onu bekler.

## Değişkenler (iki ağ, tek dosya)

Aynı compose dosyası iki ağı da çalıştırır; ağı yalnızca değişkenler seçer. Hiçbiri girilmezse bugünkü GIWA Sepolia
kurulumu aynen çalışır. Gizli olmayan ayarların tamamı (testnet varsayılanı → mainnet'te girilecek değer):

| Değişken | Servis(ler) | Testnet (boş bırakılınca) | Mainnet |
|---|---|---|---|
| `LAUNCHPAD_NETWORK` | api ve yuvalar (`PONDER_CHAIN`), xbot, keeper | `giwa-sepolia` | `giwa` |
| `GIWA_CHAIN_ID` | api, yuvalar, xbot ve keeper (`CHAIN_ID`) | yok sayılır | GIWA mainnet zincir kimliği (zorunlu) |
| `GIWA_EXPLORER_URL` | api, yuvalar, xbot ve keeper (`EXPLORER_URL`) | yok sayılır | explorer adresi (zorunlu; bot ister) |
| `GIWA_SEPOLIA_RPC_URL` | api ve yuvalar | `https://sepolia-rpc.giwa.io`; virgüllü sıralı liste olabilir (Nodit denemesi önde, aşağıda) | — (mainnet'te okunmaz) |
| `GIWA_RPC_URL` | api ve yuvalar | — | virgüllü sıralı liste: ücretli uç önde, herkese açık arkada (zorunlu) |
| `RPC_URL` | xbot (bot, monitör, puan işinin imza denetimi) | `https://sepolia-rpc.giwa.io` | virgüllü sıralı liste: ücretli önde, herkese açık arkada |
| `MONITOR_RPC_URL` | xbot (yalnızca monitör) | boş = `RPC_URL` | gerekirse ayrı liste |
| `KEEPER_RPC_URL` | keeper (`RPC_URL`) | `https://sepolia-rpc.giwa.io` | **tek** mainnet RPC adresi (keeper liste almaz) |
| `SITE_URL` | xbot (yanıtlardaki linkler, X görevi talep mesajı) | `https://ballast.exchange` | site adresi değişirse |
| `POLL_MS` | yuvalar (zincir başı sorgu aralığı) | `500` | aynı |
| `RPC_MAX_RPS` | yuvalar (RPC isteği/sn tavanı) | `20` | ücretli RPC'nin izin verdiği kadar |
| `RATE_LIMIT_PER_MIN` | api (IP başına, yalnızca önbellekte olmayan istekler) | `1200` | aynı |
| `INDEXER_BLUE_TAG`, `INDEXER_GREEN_TAG` | indexer yuvaları: imaj etiketi | `main` (CI `idx-<indexing id>` yazar) | aynı |
| `INDEXER_BLUE_ON`, `INDEXER_GREEN_ON` | indexer yuvaları: `1` indeksler, `0` boşta bekler | mavi `1`, yeşil `0` (sonra CI yazar) | aynı |
| `XBOT_MAX_PER_AUTHOR_DAILY`, `XBOT_MAX_PER_HOUR`, `XBOT_MAX_QUEUE_MINUTES` | xbot | botun varsayılanı (3, 20, 180) | isteğe göre |
| `XBOT_GAS_GIFT_WEI` | xbot | `500000000000000` (0,0005 ETH) | isteğe göre |
| `XBOT_DAILY_BUDGET_WEI` | xbot: son 24 saatte lansman ücreti + gaz hediyesi tavanı (`0` = sınırsız) | `100000000000000000` (0,1 ETH) | bütçeye göre |
| `XBOT_MIN_BALANCE_WEI` | xbot: cüzdan bunun altına inince lansman durur (`0` = kapalı) | `1500000000000000` (0,0015 ETH) | aynı ya da üstü |
| `XBOT_INTERNAL_TOKEN` | web ve xbot (gizli) | boş = kontrol yok | rastgele 32 bayt |
| `ADMIN_SESSION_SECRET` | web (gizli): sahip konsolunun oturum çerezini imzalar (en az 32 karakter) | boş = her açılışta rastgele; sahip oturumları her yeniden başlatmada biter | rastgele 32 bayt (`openssl rand -hex 32`) |
| `XRESOLVE_MAX_PER_HOUR`, `XRESOLVE_MAX_PER_CALLER_HOUR` | xbot: X'e giden handle aramaları, saatte toplam / ziyaretçi başına (ziyaretçi sınırı yalnızca `XBOT_INTERNAL_TOKEN` ayarlıyken) | `600`, `20` | aynı |
| `KEEPER_PRIVATE_KEY`, `KEEPER_DRY_RUN`, `KEEPER_*`, `L1_RPC_URLS` | keeper | anahtarsız boşta bekler; `KEEPER_DRY_RUN=1` | aşağıda "Keeper" |
| `ALERT_WEBHOOK_URL` | keeper ve xbot (monitör, puan işi; gizli: URL'nin kendisi kimlik bilgisidir) | boş = alarmlar yalnızca loglanır | https webhook (aşağıda "İzleme") |
| `MONITOR_*` | xbot (monitör) | `apps/xbot/README.md` "Monitor" varsayılanları | `MONITOR_FROM_BLOCK=deploy` ilk açılışta; beklenen adresler deployment JSON'undan |
| `POINTS_SEASON0_START`, `POINTS_SEASON0_END`, `POINTS_SEASON1_START` | xbot (puan işi) | boş = sezon başlamadı | aşağıda "Airdrop puanları" |
| `POINTS_ADMIN_TOKEN` | web ve xbot (gizli, ikisine aynı değer) | boş = `XBOT_INTERNAL_TOKEN`; o da boşsa admin'in Airdrop kartı kapalı | rastgele 32 bayt |
| `POINTS_EXCLUDED`, `POINTS_ENABLED` | xbot (puan işi) | boş; `1` | yeni keeper ve ekip cüzdanları |
| `KEEPER_INDEXER_URL` | keeper (`INDEXER_URL`): kayıtlı quote listesi, fiyatları ve `/lag` | `http://api:42069` (compose varsayılanı) | aynı |
| `QUOTE_PRICES` | api ve yuvalar: ek quote fiyat kaynakları, adrese göre JSON (`apps/indexer/src/quotes.ts`, docs/LAUNCHPAD.md §6); değişince yeniden başlatma yeter, baştan indeksleme yok | boş | gerektiğinde |
| `KEEPER_QUOTES`, `KEEPER_SKIP_QUOTES`, `KEEPER_QUOTE_OVERRIDES`, `KEEPER_MAX_PRICE_JUMP_BPS`, `KEEPER_MAX_INDEXER_LAG_S` | keeper: hangi quote'lar, istisnalar, quote başına hedef ve korumalar (`apps/keeper/README.md`) | boş = tüm kayıtlı quote'lar | aynı |
| `COMPOSE_PROFILES` | Compose | boş = keeper başlamaz | `keeper` |

CORS her zaman `*`'dır (Ponder'ın sunucusu öyle sarar; veri herkese açık ve kimlik bilgisiz, CDN tek kopyayı her
kökene verir); eski `ALLOWED_ORIGINS` değişkeni kaldırıldı, panelde varsa silinebilir.

Boş bırakılan bot ve keeper ayarları kendi kodlarındaki varsayılanı alır; indexer'ın sayısal ayarlarının varsayılanı
compose'ta yazılıdır (boş değer orada 0 okunurdu). Web'e iki değer compose'tan gelir: `INDEXER_INTERNAL_URL:
http://api:42069` (sunucu tarafı ilk veri Cloudflare'e çıkıp geri dönmeden compose ağından okunur) ve `XBOT_URL`.
`PONDER_SCHEMA` yalnızca yerel çalıştırma içindir; sunucuda girilmez (iki yuvayı tek şemaya koyardı).

**RPC listeleri.** `GIWA_SEPOLIA_RPC_URL` / `GIWA_RPC_URL` (indexer), `RPC_URL` ve `MONITOR_RPC_URL` (xbot) virgüllü,
sıralı listelerdir (viem `fallback`, sıralama yok): ilk uç kullanılır, sıradaki yalnızca öncekinin hata verdiği
istekte; tek adres eskisi gibi çalışır. Sahip kararı (2026-11-29): her yerde ücretli uç önde, herkese açık
`https://sepolia-rpc.giwa.io` (mainnet'te GIWA'nın genel ucu) arkada. `KEEPER_RPC_URL` hâlâ **tek** adres alır.
Testnet'te Nodit denemesi (2026-11-29 → ~2026-12-29): deneme planında `eth_getLogs` en fazla ~10 blok; daha geniş bir
aralığın hatasında istek herkese açık uca düşer, monitör aralığını yarıya indirir (varsayılanı zaten 10 blok).
Ücretli adres anahtarını içerir: yalnızca Coolify'a girilir (sahip), depoda ve CI'da yoktur; servisler loga
yalnızca host yazar. Deneme bitmeden önce ücretli plana geçilir ya da Nodit listelerden çıkarılır. Mimari:
`docs/MAINNET.md` §8.

**Aynı veritabanında iki ağ.** Botun tabloları ağa göre ayrıdır (`ballast_app.x_launches` satırları `chain_id` taşır,
`xbot_state` anahtarları `since_id:<chainId>` biçimindedir, monitörün imleci `monitor:<chainId>`; `paused` anahtarı her
iki botu durdurur). Indexer şemaları
ise ağa göre adlanmaz, `ballast_live` tektir ve yuvalar açılışta çalışmayan eski indeks şemalarını düşürür; iki ağın
indexer'ı aynı Postgres'te çalıştırılmaz. Sunucu iki yığını yan yana kaldırmaz (LAUNCHPAD.md §9): mainnet günü testnet durur ya da başka yere taşınır.

## Mainnet'e geçiş

Sahip kararı (2026-11-28): mainnet'le birlikte testnet tamamen kapanır, verisi silinir (arşiv yok); ayrı bir mainnet
servisi kurulmaz, bu servis mainnet'e çevrilir. Tam akış (kontratlar, yeni cüzdanlar, geri dönüş) `docs/MAINNET.md`
§5 ve §6 adım 1'de; burada yalnızca sunucu ve CI'nın sırası var. Web imajı ağını derlemede gömer, sunucu ise ağını
Coolify değişkenlerinden alır; ikisi aynı ağı söylemelidir.

**Ağ koruması.** Veritabanı tek bir zincire aittir: `ballast_meta.network` (tek satır). `api`, indexer yuvaları
(`scripts/indexer-entry.mjs`) ve bot (`apps/xbot/src/store.ts`) başlarken boşsa kendi zincirlerini yazar, doluysa
karşılaştırır; başka bir zincire ayarlı bir konteyner hiçbir şey yazmadan durur ve logunda
`this database holds chain <id>'s data` yazar. Yani mainnet ayarları silmeden önce girilirse hiçbir şey bozulmaz,
konteynerler yalnızca kalkmaz.

0. **Season 0'ı dışa aktar:** admin → Airdrop → Seasons'ta Season 0'ın bitişi girilir, bir dakika içinde son anlık
   görüntü (`Season 0 final`) yazılır, Snapshots'tan CSV indirilir ve sahibin yedeğine konur
   (`docs/MAINNET.md` §6 adım 1.1). Silmeden sonra geri gelmez.
1. **Durdur:** `api`, `indexer-blue`, `indexer-green`, `web`, `xbot`, `keeper` → Stop. `postgres` çalışır kalır.
2. **Sil (geri alınamaz, sahibin o anki onayıyla):** `wipe-database.sql` (bu klasörde) Postgres'te çalıştırılır:
   `docker exec -it postgres-<servis uuid> psql -U ballast -d ballast` → dosyanın `begin;`'den sonuna kadarki kısmı
   yapıştırılır. Son satırda yalnızca `public` kalmalı.
3. **Coolify değişkenleri:** yukarıdaki tablonun mainnet sütunu (`LAUNCHPAD_NETWORK=giwa`, `GIWA_CHAIN_ID`,
   `GIWA_RPC_URL`, `GIWA_EXPLORER_URL`), mainnet `QUOTE_PRICES`, botun mainnet cüzdanı (`XBOT_PRIVATE_KEY`, fonlanmış)
   ve `XBOT_ENABLED=0`; botun `RPC_URL`'i mainnet listesi (ücretli önde), `KEEPER_RPC_URL` tek mainnet adresi;
   `MONITOR_FROM_BLOCK=deploy`, `ALERT_WEBHOOK_URL`; `POINTS_SEASON0_START` / `_END` (Season 0'ın zamanları, sayfada
   görünsün diye), `POINTS_SEASON1_START`, `POINTS_EXCLUDED` (yeni keeper ve ekip). Hiçbir şey başlatılmaz.
4. **GitHub Actions Variables:** `NEXT_PUBLIC_NETWORK=giwa`, `NEXT_PUBLIC_CHAIN_ID`, `NEXT_PUBLIC_EXPLORER_URL`,
   `NEXT_PUBLIC_RPC_URL`, `NEXT_PUBLIC_RPC_FALLBACKS`, `NEXT_PUBLIC_L1_RPC_URL`, `NEXT_PUBLIC_INDEXER_URL`,
   `NEXT_PUBLIC_SITE_URL` (aynı kalanlar da açıkça girilir); gerekiyorsa `NEXT_PUBLIC_PRECONF_RPC_URL`,
   `NEXT_PUBLIC_DOJANG_HELP_URL`. Mainnet derlemesi bunlardan biri eksikse `plan` adımında durur.
5. **Push:** deployment commit'i (`contracts/deployments/launchpad/<chainId>.json`). `images` her imajı mainnet için
   derler (deployment dosyası indexing id'ye de girer). `rollout.sh` `/lag`'ın cevap vermediğini ve hiçbir yuvanın
   çalışmadığını görür: `indexer-blue`'yu bu sürümün indeksiyle, ardından `api`, `web` ve `xbot`'u başlatır. API, mavi
   `startBlock`'tan indeksleyip bitirene kadar bekler (alan adı o süre 502); `rollout.sh` en çok bir saat bekler.
   1 ile 5 arasında başka push yapılmaz.
6. **Kontrol:** `GET <api>/lag` → `"slot":"blue"` ve mainnet blokları, `GET <site>/api/build` → yeni kaynak. Bot önce
   `XBOT_ENABLED=1` + `XBOT_DRY_RUN=1` ile.

## Keeper

Açılış fiyatı güncelleyicisi (`apps/keeper`, imaj `ballast-keeper`, 128 MB, veritabanı ve port yok, iç `/health`
8090'da). Compose'ta `keeper` profilinin arkasındadır: Coolify değişkenlerine `COMPOSE_PROFILES=keeper` girilmeden
başlamaz (Coolify'ın profili uyguladığı compose kopyası güncellendikten sonra panelde doğrulanmalı: keeper konteyneri
profil yokken listede olmamalı). Anahtarsız (`KEEPER_PRIVATE_KEY` boş) çalışırsa boşta bekler ve `/health` 200 döner;
`KEEPER_DRY_RUN` varsayılanı 1'dir. Takvim: günde bir 00:00 UTC'de (`KEEPER_DAILY_AT_UTC`) bütün quote'lar hedefe
(`KEEPER_TARGET_MCAP_USD`, öneri 5000) en yakın tick'e tek işlemde; arada yalnızca %50'lik bandı (`KEEPER_DEVIATION_BPS`)
aşan bir quote yazılır, yani olağan bir gün bir işlem ya da hiç (`apps/keeper/README.md`, "Schedule"). Sahip adımları:

1. Yeni bir anahtar üret (başka hiçbir yerde kullanılmamış) ve az bir ETH ile fonla.
2. Coolify'a `KEEPER_PRIVATE_KEY` (gizli), `KEEPER_RPC_URL`, gerekirse `ALERT_WEBHOOK_URL` ve `COMPOSE_PROFILES=keeper`.
3. Sahip cüzdanından (sunucuda durmaz) `setPriceUpdater(<keeper adresi>)`.
4. `KEEPER_DRY_RUN=1` ile çalıştır, logları oku (her döngüde neye karar verdiği yazar).
5. `KEEPER_DRY_RUN=0`. Kapatmak için sahip cüzdanından `setPriceUpdater(0x0)` (kontrat düzeyinde), ya da profili kaldır.

## İzleme (monitör)

`xbot` konteynerinin içinde, botla aynı süreçte salt okunur bir monitör çalışır (`apps/xbot/src/monitor`,
`apps/xbot/README.md` "Monitor"); yeni konteyner yoktur, anahtar kullanmaz, işlem göndermez ve `XBOT_ENABLED` ne derse
desin çalışır. Bildirdikleri, tek bir JSON POST'la `ALERT_WEBHOOK_URL`'e (Slack `text`, Discord `content`):

- **Zincirde sahip seviyesindeki her işlem** (factory, hook, DojangGate, dividend takipçileri): sahiplik devri,
  `priceUpdater`, lansman anahtarı, quote kaydı ve açılış tick'i, vergi politikası, lansman ücreti, Dojang ayarları,
  dividend acil çekimi; eski → yeni, explorer bağlantısı ve gönderen. Gönderen beklenen sahip, `priceUpdater`, creator
  admin, deployer ya da `MONITOR_TRUSTED_SENDERS` değilse alarm CRITICAL'dır.
- **Olması gereken ayarlar** (10 dk'da bir): factory sahibi, bekleyen devir yok, `priceUpdater`, protokol ücret alıcısı.
- **Canlılık** (dakikada bir): API'nin `/health`'i (compose ağı), sitenin `/robots.txt`'i (Cloudflare üzerinden),
  indexer gecikmesi (`/lag`, 120 sn üstü 5 dk), botun döngüsü, RPC. Bir sorun 3 dk sürünce alarm, 6 saatte bir
  hatırlatma, düzelince tek RECOVERED. Konteyner tümden düşerse kendini bildiremez: bunun için
  `MONITOR_HEARTBEAT_URL` (sunucunun dışında bir ölü adam anahtarı, ör. healthchecks.io).

İmleç `ballast_app.xbot_state`'te (`monitor:<chainId>`): yeniden başlama ne kaçırır ne tekrarlar. İlk açılışta imleç
yoksa zincirin ucundan başlar; mainnet günü `MONITOR_FROM_BLOCK=deploy` kurulum bloğundan başlatır (kurulumdan bu yana
her sahip işlemi bir kez bildirilir; imleç yazıldıktan sonra değer yok sayılır). Beklenen sahip, `priceUpdater` ve
hazine deployment JSON'undan gelir. Sahip adımı: bir webhook oluşturup `ALERT_WEBHOOK_URL`'e girmek (gizli; URL
kimlik bilgisidir; keeper ve puan işi de aynısını kullanır). Girilmezse alarmlar yalnızca loglanır (`monitor.alert`).
Durum: `/health` → `monitor` (son tarama, taranan blok, düşen kontroller; durum kodunu etkilemez). RPC yükü dakikada
~7 çağrı (10 bloklu aralık).

## Airdrop puanları

Puan işi ve `/points/*` API'si de `xbot`'un içindedir (`apps/xbot/src/points`, README "Airdrop points"): dakikada
bir sezonu ham işlemlerden yeniden hesaplar, tabloları `ballast_app.points_*`; işlem göndermez, token taşımaz, X API'si
kullanmaz (X görevleri cüzdan imzasıyla beyan edilir, doğrulanmaz). Site `/airdrop` sayfasını ve admin'in Airdrop
kartını `XBOT_URL` üzerinden bu servise bağlar.

Sahibin canlıya alma adımları (testnet, Season 0):

1. `POINTS_ADMIN_TOKEN` (`openssl rand -hex 32`): tek Coolify değişkeni, compose onu hem `web`'e hem `xbot`'a verir.
   Boşsa `XBOT_INTERNAL_TOKEN` kullanılır; ikisi de boşsa admin'in Airdrop kartı kapalıdır (`503 admin_disabled`).
2. `POINTS_EXCLUDED`: puan kazanmayacak ekip cüzdanları (deployment'ın kendi adresleri ve bot cüzdanı zaten hariç;
   mainnet'te keeper adresi de buraya).
3. Season 0'ın başlangıcı: admin → Airdrop → Seasons (ya da `POINTS_SEASON0_START`, ISO). Başlamadan hiçbir şey
   hesaplanmaz; sayfa geri sayım gösterir.
4. Kampanya gönderisi: X'te paylaşılır, sonra admin → Airdrop → Posts'a bağlantısı girilir (repost görevi ancak o
   zaman talep edilebilir).
5. Kontrol: `/airdrop` canlı, admin → Airdrop → Runs'ta dakikada bir başarılı çalıştırma; `/health` → `points`.

Alarmlar (`ALERT_WEBHOOK_URL`): üç başarısız çalıştırma üst üste, sezon canlıyken 15 dk başarılı çalıştırma yok,
indexer 10 dk'dan fazla geride, bir cüzdan bir saatte 1.000 puandan fazla. Haftalık anlık görüntüler kendiliğinden;
Season 0'ın son anlık görüntüsü mainnet günü silmeden önce CSV olarak dışa aktarılır ("Mainnet'e geçiş", adım 0).

## Güvenlik adımları (sahip)

**1. Doğrudan IP'ye gelenler (kodda, sahip adımı yok).** Sunucunun 80/443'ü herkese açık ve firewall Bootr'la ortak
olduğu için öyle kalır; biri Cloudflare'i atlayıp `77.42.90.52`'ye doğrudan gelebilir. İki önlem kodda:
- **IP başına sınırlar** (`RATE_LIMIT_PER_MIN`, `/api/x/resolve`, `/api/upload`, geri bildirim, admin girişi) istemciyi
  `clientAddress` (`packages/sdk/src/edge.ts`) ile bulur: Coolify'ın proxy'si bağlanan adresi `x-forwarded-for`'un
  sonuna ekler; o adres Cloudflare'in aralıklarındansa `cf-connecting-ip` geçerlidir, değilse bağlanan adresin
  kendisi. Doğrudan gelen biri başlık uydurarak her istekte yeni bir adres seçemez. Cloudflare'in aralık listesi o
  dosyada (https://www.cloudflare.com/ips-v4, https://www.cloudflare.com/ips-v6; yılda bir bakılır, eksik bir aralık
  yalnızca arkasındaki ziyaretçilerin tek sınırı paylaşması demek).
- **Ponder'ın iç uçları** `/metrics`, `/status`, `/ready`: `patches/ponder@0.17.12.patch` bunları proxy'den gelen
  (`x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`… taşıyan) her isteğe 404 ile kapatır; konteynerin sağlık
  kontrolü ve `/lag` içeriden (127.0.0.1) okur, etkilenmez. Ponder sürümü yükseltilirken yama yeniden uygulanır
  (`pnpm patch ponder@<sürüm>`), uymazsa `pnpm install` hata verir.

Bunun kapatmadığı: doğrudan IP'ye gelen istekler Cloudflare'in önbelleğini ve WAF'ını atlar (önbellekte olmayan her
istek veritabanına gider, ama IP başına sınırın altında).

**2. Cloudflare WAF kuralı (yapıldı, 2026-11-26).** Security → Security rules → Custom rule: ifade
`(http.host eq "api.ballast.exchange" and http.request.uri.path in {"/metrics" "/status" "/ready"})`, eylem **Block**.
Kodla aynı uçları kapatır; Cloudflare'den gelen istek origin'e hiç ulaşmaz. `/health` ve `/lag` açık.

**3. Servis başına Postgres rolü (öneri, canlı göç sahibin işi).** Bugün indexer, web ve bot aynı süper kullanıcıyla
(`ballast`) bağlanır: birinde bir açık diğerlerinin tablolarını da açar. Öneri: `ballast_indexer` (kendi
`ballast_<hash>` şemaları ve `ponder_sync`; şema oluşturma yetkisi), `ballast_web` (`ballast_app.feedback` okuma/yazma,
`ballast_app.x_accounts` okuma), `ballast_xbot` (`ballast_app.x_launches`, `xbot_state`, `x_accounts` okuma/yazma ve
migration için `ballast_app` üzerinde `CREATE`); süper kullanıcı yalnızca bakım için. Göç: rolleri `psql` ile oluştur,
`GRANT`'leri ver, compose'taki üç `DATABASE_URL`'i rol başına parolayla değiştir (yeni gizli değişkenler), yeniden
başlat. Bir yayın penceresinde, yedekten sonra yapılır.

**4. Bot ↔ site sırrı.** `XBOT_INTERNAL_TOKEN` girilir (yukarıda).

## Cloudflare: API önbelleği (sahip)

Indexer her cevaba yolun TTL'ini yazar (`cache-control: public, max-age=N, s-maxage=N, stale-while-revalidate=5N`,
N = 2–60 sn; hatalar `no-store`), zayıf bir `ETag` verir (`If-None-Match` ile 304) ve CORS başlığı herkes için aynıdır
(`*`, `Vary: Origin` yok); yani bir kenar kopyası her ziyaretçiye verilebilir. Ama Cloudflare JSON'u varsayılan olarak
önbelleğe almaz; aşağıdaki kural 2026-11-26'da eklendi (öncesinde cevaplar `cf-cache-status: DYNAMIC`). Kural:

- Cloudflare → alan adı → Caching → **Cache Rules** → Create rule. Eşleşme: `Hostname equals api.ballast.exchange`
  (ve `Request Method equals GET`).
- Cache eligibility: **Eligible for cache**. Edge TTL: **Use cache-control header if present, bypass cache if not**
  ("respect origin"). Browser TTL: **Respect origin**. Cache key: varsayılan (sorgu dizgisi dahil).
- Doğrulama: `curl -sI https://api.ballast.exchange/stats` iki kez: ikincisinde `cf-cache-status: HIT` (ya da
  `REVALIDATED`/`EXPIRED`) ve `age`. Site `fetch(..., { cache: 'no-store' })` ile ister (istek başlığı
  `Cache-Control: no-cache`); bir tarayıcıdan gelen istekte de `cf-cache-status: HIT` görüldüğü doğrulanmalı.

Kural açıkken origin, ziyaretçi sayısından bağımsız olarak URL başına TTL'de bir istek görür (her Cloudflare veri
merkezinden ayrı). Ölçüm ve kuralsız durum: `docs/ARCHITECTURE.md` "Zincir okuma ve önbellek".

## Deploy

`main`'e push yeter. Takip: GitHub → Actions → `images`; `deploy` işi önce aynı commit'in `ci`'sini bekler (kırmızıysa
hiçbir şey yayınlanmaz), sonra imajları `main` (indexer'ı ayrıca `idx-<indexing id>`) etiketler ve `rollout.sh`'ı
çalıştırır: önce compose kopyasının eşitlenmesi (yukarıda 3. madde; değiştiyse `api`, `web`, `xbot` yeniden kalkar),
gerekirse indexer yuvası değişimi (aşağıda), sonra yalnızca imajı değişen `api`, `web`, `xbot`, `keeper`
(keeper yalnızca çalışıyorsa) tek tek; en sonda API'nin (`GET /lag` → `source`) ve sitenin (`GET /api/build` →
`source`) yeni kaynakla gelmesini 5 dakika bekler; gelmezse iş kırmızıya düşer. İşin özeti (Actions → çalıştırma →
Summary) canlı yuvayı, indexing id'yi ve hangi konteynerin yenilendiğini yazar.

Elle yayın: Coolify'da Service → **"Pull latest and restart"** (yalnızca `images` o commit için yeşilse; yoksa önceki
`:main` çekilir). Bu bütün konteynerleri (Postgres dahil) yeniden başlatır, yaklaşık bir dakika site ve API kesilir;
yuvalar `INDEXER_<YUVA>_ON`'a göre kalkar (kapalı yuva boşta bekler) ve canlı yuva kendi şemasında sürer. Yeni imajın
gerçekten çalıştığını sunucuda görmek için `docker inspect <konteyner> --format '{{.Image}}'` ile `docker image inspect
ghcr.io/dnebayis/ballast-<servis>:main --format '{{.Id}}'` aynı olmalı. Belirli bir commit'e dönmek için Coolify'da
`IMAGE_TAG=sha-<kısa commit>` (api, web, bot, keeper) + "Pull latest and restart". "Force Restart", "Force Deploy" ve
"Force Cleanup Containers" olağan yolun parçası değildir; çalışan servis üzerinde Force Cleanup yapılmaz.

## Indexer: mavi/yeşil

Indexer imajı üç konteynerde çalışır:

- `api`: herkese açık REST API, `ponder serve --schema ballast_live`. İndekslemez, yaklaşık bir saniyede açılır;
  `api.ballast.exchange` bunun üzerindedir. `ballast_live` bir **views şemasıdır**: içindeki her tablo canlı yuvanın
  şemasına bakan bir view'dır.
- `indexer-blue`, `indexer-green`: iki yuva. Çalışan yuva `ballast_<yuva>_<indexing id>` şemasına indeksler
  (`ponder start --views-schema ballast_live`); yetişince Ponder `ballast_live`'ın view'larını tek transaction'da
  kendi şemasına çevirir, çalışan API yeniden başlamadan yeni veriyi okur. Olağan durumda bir yuva indeksler, öteki
  `INDEXER_<YUVA>_ON=0` ile yalnızca uyur.

**Indexing id** (`scripts/indexing-id.sh`, `/lag` → `indexing`): indeksi belirleyen dosyaların hash'i: `ponder.config.ts`,
`ponder.schema.ts`, `src/` (`src/api` ve testler hariç), `packages/sdk/src` (testler hariç), `contracts/deployments`,
`patches/`, yuvanın çalışma biçimi (`apps/indexer/Dockerfile`, `scripts/indexer-entry.mjs`) ve lockfile'da indexer ile
SDK'nın çözülmüş bağımlılıkları (ponder sürümü ve yama hash'i). Ponder'ın kendi
build id'sinin girdilerini kapsar (yoksa aynı şemada farklı build = MigrationError). Bir yayında:

- **Id aynı** (REST API, belgeler, test, site, bot, keeper değişikliği): canlı yuvaya hiç dokunulmaz, durmadan
  indekslemeye devam eder; yalnızca `api` konteyneri yeni imajı alır (birkaç saniyelik geçişi Cloudflare'in
  `stale-if-error` kopyası kapatır). Elle yeniden başlatılan bir yuva kendi şemasında kaldığı yerden sürer (Ponder'ın
  crash recovery'si: eski sürecin kilidi için ~20 sn bekler, sonra saniyeler; yerelde 500+ istekte tek hata görülmedi).
- **Id değişti** (handler, şema, config, SDK, deployment, ponder, Dockerfile, giriş betiği): boştaki yuva `idx-<yeni id>` ile açılır, başlangıç
  bloğundan yeni şemaya indeksler (RPC verisi ortak `ponder_sync` önbelleğinden gelir; handler'lar baştan çalışır),
  canlı yuva bu sırada hizmet verir. `rollout.sh` `/lag`'ın yeni yuvayı ve yeni id'yi göstermesini en çok 60 dakika
  bekler, sonra eski yuvayı kapatır (`_ON=0`, stop). Bekleme süresi dolarsa iş kırmızıya düşer, canlı yuva olduğu gibi
  kalır, yeni yuva indekslemeye devam eder; sonraki çalıştırma onu kaldığı yerden alır. Site, bot ve API ancak değişim
  bittikten sonra yenilenir (yeni API yeni şemayı bekleyebilir).
- **Hangi yuva canlı**: yalnızca veritabanından, `/lag` → `slot` ve `indexing` (views'ın baktığı şemanın adı). Elle
  tutulan bir değişken yoktur, kayamaz.
- **Eski şemalar**: bir yuva açılırken `ballast_<yuva>_<id>` ve eski tip `ballast_<id>` şemalarını temizler; kendi
  şeması, `ballast_live`'ın baktığı, son 60 sn içinde yaşayan ve bir önceki bitmiş indeks (geri dönüş için) kalır.
  `ballast_app`, `ballast_live`, `ponder_sync` hiç dokunulmaz.
- **Çift ve fiyat ayarları**: quote fiyat kaynakları çalışma zamanı ayarına taşınıyor (admin konsolu; `apps/indexer/
  src/quotes.ts`): ayardan gelen bir değişiklik kodu değiştirmediği için indexing id'yi değiştirmez, yeniden indeksleme
  olmaz. `src/` altındaki koda dokunan her değişiklik ise (fiyat okuyan kod dahil) yeni bir id ve bir yuva değişimidir.

**Coolify'daki durum.** Boştaki yuva (`INDEXER_<YUVA>_ON=0`) bilerek kapalıdır ve Coolify onu **Exited** gösterir; bu
yüzden servis panelde "Degraded" görünebilir. Bu bir arıza değildir: canlı yuvayı `/lag` → `slot` söyler.

### Geçiş (bir kez, sahip; yapıldı)

Eski tek `indexer` konteynerinden bu düzene kesintisiz geçiş; 2026-11-28'de yapıldı, eski `indexer` servisi
2026-11-29'da Coolify'dan da kaldırıldı. Aşağısı kayıt için. Sıra önemli: compose yapıştırıldıktan sonra commit
`main`'e gelene kadar servis yeniden başlatılmaz.

1. **Token**: Coolify → Keys & Tokens → API Tokens. `COOLIFY_TOKEN`'ın **read, write, deploy** yetkileri yoksa bu
   yetkilerle yeni bir token oluştur, GitHub → depo → Settings → Secrets and variables → Actions → Secrets →
   `COOLIFY_TOKEN`'ı güncelle.
2. **Compose**: Coolify → proje → Ballast servisi → **Edit Compose File** → `deploy/coolify/docker-compose.yml`'ın yeni
   içeriğini yapıştır → **Save**. Restart'a / Deploy'a **basma**. (Eski `indexer` konteyneri çalışmaya ve
   `api.ballast.exchange`'e cevap vermeye devam eder.)
3. **Alan adı**: `api.ballast.exchange` eski `Indexer` uygulamasında kayıtlı ve Coolify alan adını taşımaz
   ("Remove and re-add to move"). Eski `Indexer` satırı hâlâ görünüyorsa alan adını oradan kaldır → Save. Sonra `api`
   satırına ekle: Protocol `https`, Domain `api.ballast.exchange`, Port `42069`, Path boş → Save. Kaldırmak trafiği
   kesmez: yönlendirme çalışan konteynerin etiketlerinden gelir, onlar konteyner yeniden yaratılana kadar değişmez
   (`web`'in alan adları aynı kalır). Restart'a basma.
4. **Değişkenler**: Environment Variables'ta `INDEXER_BLUE_TAG=main`, `INDEXER_BLUE_ON=1`, `INDEXER_GREEN_TAG=main`,
   `INDEXER_GREEN_ON=0` görünmeli (compose'tan gelir; yoksa bu değerlerle ekle). `PONDER_SCHEMA` varsa sil.
5. **Push / merge**: bu değişikliği `main`'e al. CI şunu yapar: imajları derler, `main` ve `idx-<id>` etiketler;
   `/lag`'da yuva olmadığını görür (ilk geçiş) → `indexer-blue`'yu başlatır (başlangıç bloğundan, önbellekten
   indeksler), hemen ardından `api`'yi başlatır: `ballast_live` henüz yoksa API onu eski konteynerin şemasından
   (`ballast_<eski hash>`, eski konteyner onu güncellemeye devam ediyor) kurar, yani veri bayatlamaz. Alan adını iki
   konteyner istese de Traefik yalnızca birine yönlendirir; 2026-11-28 geçişinde bu eski `indexer` oldu, yani CI'ın
   beklediği `"slot":"blue"` eski konteyner durana kadar görünmez.
6. **Eski konteyneri kaldır** (mavi yetişince, CI'ı beklemeden): Coolify → Indexer Blue → Logs'ta `Indexed block`
   satırları saniyede bir tek blok ilerliyorsa mavi canlıdır. Sonra Coolify → Servers → sunucu → Terminal (ya da
   SSH) → `docker rm -f indexer-i7y0nafvwipol8td3jyuvrpb`. Yalnızca bu konteyner; `coolify*` ve Bootr'a ait hiçbir
   şeye dokunulmaz. Trafik birkaç saniyede `api`'ye geçer, CI `/lag` → `"slot":"blue"`'yu görür ve web, bot ve
   keeper'ı (değiştiyse) yeniler. Eski şema bir sonraki yuva açılışında temizlenir.
7. **Kontrol**: `curl -s https://api.ballast.exchange/lag` → `"slot":"blue"`, `"indexing":"<12 hex>"`, `lagSeconds`
   küçük; `docker ps --format '{{.Names}}' | grep i7y0nafvwipol8td3jyuvrpb` → `api-`, `indexer-blue-`, `indexer-green-`
   (yeşil boşta), `web-`, `xbot-`, `postgres-` (keeper profille).

Bu sürede bellek geçici olarak ~700 MB artar (eski indexer + mavi + api) ve 6. adımda geri iner.

### Geri dönüş (sahip)

**Indexer'ı bir önceki indekse döndürmek** (yeni yuva canlı, öncekinin şeması duruyor; ör. yeşil canlı, mavi önceki):

1. Coolify → servis → Environment Variables: `INDEXER_BLUE_ON=1`, `INDEXER_GREEN_ON=0` (`INDEXER_BLUE_TAG`'e
   dokunma: önceki id'nin imajını gösteriyor). İkisi aynı anda `1` bırakılmaz: yetişen her yuva views'ı kendine çevirir.
2. **Pull latest and restart** (yaklaşık bir dakika kesinti). Mavi kendi şemasında kaldığı yerden sürer, aradaki
   blokları yetiştirip `ballast_live`'ı kendine çevirir; o ana kadar API yeşilin verisini verir.
3. Kontrol: `/lag` → `"slot":"blue"`. Sonra hatalı değişikliği geri alan commit'i push'la: indexing id yine
   mavininkine eşit olur, CI yuvaya dokunmaz. Commit geri alınmazsa sonraki yayın yeşile yeniden geçer.

API, site, bot ya da keeper imajını geri almak: `IMAGE_TAG=sha-<kısa commit>` + Pull latest and restart (yukarıda).

### Kısa kesintiler (sahip, öneri)

Konteyner başına yenileme, eski konteyner durup yenisi sağlıklı olana kadar ~2–5 sn 502 bırakır (`api` ~1 sn'de açılır,
proxy sağlık kontrolünü bekler; `start_interval: 2s` Docker Engine 25+ ister). Bunu kenarda örtmek için:

- API kodu (`apps/indexer/src/api/index.ts`, başarılı cevaplar) `cache-control`'a `stale-if-error=60` yazar:
  Cloudflare origin 5xx verdiğinde 60 sn'ye kadar son kopyayı verir. `/live` (anlık güncelleme akışı) `no-store`
  döner; mevcut Cache Rule origin başlığına uyduğu için önbelleğe alınmaz, ek kural gerekmez. Yayından sonra
  `curl -N https://api.ballast.exchange/live` hemen `hello`, 15 sn'de bir `: hb` göstermeli.
- Cloudflare → alan adı → Caching → Configuration → **Serve Stale Content While Revalidating**: açık kalır (varsayılan).
  Mevcut Cache Rule ("Use cache-control header if present") değişmez.
- Doğrulama: `curl -sI https://api.ballast.exchange/stats` → `cache-control` içinde `stale-if-error`; bir yayın
  sırasında `cf-cache-status: STALE` görülebilir.

## Bellek

Sınırlar: postgres 384 MB, api 256 MB, indexer yuvası 448 MB (her biri), web 384 MB, xbot 192 MB (bot, monitör ve
puan işi birlikte), keeper 128 MB
(profille). Olağan durumda tek yuva indeksler, boştaki yuva yalnızca uyur (birkaç MB): sınırlarda ~1,66 GB, keeper'la
~1,8 GB; kullanılan bunun yarısı kadar (yerel ölçüm: api ~140 MB, yetişmiş bir yuva ~190 MB). Yuva değişiminde ikinci
yuva backfill süresince (dakikalar; en çok bir saat beklenir) en çok 448 MB daha ekler; ilk geçişte eski `indexer`
konteyneri de sahip silene kadar çalışır (512 MB sınır). API önbelleği 48 MB ve 5.000 girdiyle sınırlıdır. Ponder'ın
salt okunur bağlantıları `work_mem = 512MB` ayarlar (Ponder'ın kendi değeri): çok büyük bir sıralama Postgres'in 384
MB sınırına dayanabilir; bugünkü veri boyutunda (onlarca MB) risk değil, veri büyürse izlenir. Postgres
`max_connections` 120: her Ponder süreci en çok 30 bağlantı açar, değişim sırasında üçü birden çalışır. Sunucudaki
diğer projeye dokunulmaz; `docker stats` ile izlenip sınırlar daraltılabilir.

## Bakım

- Loglar: Coolify panelinden ya da sunucuda `docker logs <container>`.
- Veritabanı: `docker exec -it <postgres container> psql -U ballast` (yalnızca bu projenin Postgres'i). Şemalar:
  `select nspname from pg_namespace where nspname like 'ballast%';` (`ballast_app` site ve bot, `ballast_live` API'nin
  views'ı, `ballast_<yuva>_<id>` indeksler). Eski indeks şemalarını yuva açılışta kendisi düşürür.
  `scripts/db-prune.sh` (`ponder db prune`) artık kullanılmaz: canlı yuva o an kapalıysa `ballast_live`'ı da düşürür.
- Indexer gecikmesi ve canlı yuva: `GET /lag` (`lagSeconds`, `slot`, `indexing`, `schema`; sitenin durum şeridi de
  bunu okur).
