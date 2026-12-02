# Coolify kurulumu

Arka uç (Postgres, indexer, API, keeper, monitor) Coolify'da tek bir **Docker Compose uygulaması** olarak çalışır.
Coolify depoyu çeker ve imajları sunucuda derler; dosya depo kökündeki `docker-compose.coolify.yml`. Site Vercel'dedir
ve API'yi HTTPS üzerinden okur.

| Ağ | Sunucu | Durum |
|---|---|---|
| Base Sepolia (testnet) | Hetzner `77.42.90.52` (Bootr ve Ballast ile ortak, panel `coolify.bootr.fun`) | **yayında** (2026-12-02): `https://api.rdctd.fun`, Coolify projesi `rdctd`, uygulama `rdctd-stack` (`miinhqzv8vlggcdpgtiq5gwm`) |
| Base (mainnet) | **ayrı sunucu**, kendi Coolify'ı ve kendi veritabanıyla (karar: 2026-12-02) | sonra |

Bir uygulama tek ağa hizmet eder: veritabanı ilk çalışan zincire kilitlenir (`rdctd_meta.network`), başka zincire
ayarlı bir süreç hiçbir şeye dokunmadan durur.

## Denenmiş olan (2026-12-02)

Aynı compose dosyası testnet sunucusunda Coolify dışında, geçici bir adla bir kez çalıştırıldı ve silindi:

- üç imaj sunucuda derlendi: indexer 50 sn, keeper 32 sn, monitor 26 sn (derleme adımı yok, yalnızca `pnpm install`);
- yığın ayağa kalktı, indexer başlangıç bloğundan itibaren 78 saniyede yetişti, API 4 token döndürdü;
- açık RPC ile zincirin 1 saniye (2 blok) gerisinde kaldı;
- bellek: indexer 229 MB, API 164 MB, Postgres 71 MB, keeper 71 MB, monitor 63 MB (toplam ~600 MB; sınırlar toplamı
  1,9 GB);
- Coinbase RPC'si sunucudan erişilebiliyor (200, 0,2 sn).

Ardından aynı dosya Coolify üzerinden kuruldu (API ile: proje, uygulama, değişkenler, alan adı, yayın): ilk yayın 144
saniye sürdü, API alan adından Let's Encrypt sertifikasıyla cevap veriyor, gecikme 3 saniye. Otomatik yayın (GitHub
webhook'u) kurulmadı; yayın elle ya da API ile tetiklenir.

## Bir kez yapılacaklar

1. **Dağıtım anahtarı.** Coolify → Keys & Tokens → Private Keys → New → Generate (ad: `coolify-rdctd-deploy`).
   Açık anahtarı GitHub'da `chainlm/rdctd` → Settings → Deploy keys'e **salt okunur** olarak ekle
   (`gh repo deploy-key add <dosya> --repo chainlm/rdctd --title coolify-rdctd-deploy`). Diğer projelerin anahtarı
   kullanılamaz: GitHub bir dağıtım anahtarını tek depoya bağlar.
2. **Uygulama.** Coolify → Projects → New (`rdctd`) → New Resource → *Private Repository (with Deploy Key)*:
   - depo `git@github.com:chainlm/rdctd.git`, dal `main`, anahtar `coolify-rdctd-deploy`;
   - Build Pack **Docker Compose**, Base Directory `/`, Docker Compose Location `/docker-compose.coolify.yml`.
3. **Ortam değişkenleri** (uygulama → Environment Variables). Gizli değerler yalnızca buraya girilir.

   | Değişken | Testnet değeri |
   |---|---|
   | `POSTGRES_PASSWORD` | uzun rastgele bir dize (`openssl rand -hex 24`); bir kez girilir, sonra değiştirilmez |
   | `NETWORK` | `base-sepolia` |
   | `BASE_SEPOLIA_RPC_URL` | `https://sepolia.base.org,<Coinbase Base Sepolia adresi>` (önce açık, ücretli olan yedek) |
   | `KEEPER_RPC_URL`, `MONITOR_RPC_URL` | Coinbase Base Sepolia adresi |
   | `KEEPER_PRIVATE_KEY` | fiyat güncelleyici cüzdanın anahtarı (boşsa keeper bekler) |
   | `KEEPER_DRY_RUN` | önce `1`; kayıtlar doğru görününce `0` |
   | `ALERT_WEBHOOK_URL` | uyarıların gideceği Discord / Slack webhook'u (boşsa yalnızca kayıt) |
   | `SITE_URL` | sitenin adresi (monitor erişilebilirliğini yoklar) |

4. **Alan adı.** Yalnızca `api` servisine: uygulama → Domains → `api` → `https://api.rdctd.fun:42069` (sondaki sayı
   konteynerin portudur; dışarıya 443 açılır). DNS'te (Namecheap) `api` için sunucunun IP'sine bir A kaydı vardır.
   Birden çok adres virgülle yazılır. Diğer servislere alan adı verilmez.
5. **Deploy.** İlk yayından sonra `https://<api alan adı>/lag` birkaç dakika içinde küçük bir `lagSeconds`
   göstermelidir; `schema` alanı `rdctd_blue_<kimlik>` biçimindedir.
6. **Site.** Vercel'de `NEXT_PUBLIC_INDEXER_URL` bu API adresine ayarlanır.

## Yayın

`main`'e gönderilen her değişiklik için Coolify'da **Redeploy**, ya da API ile (panel yalnızca sunucunun içinden
erişilir; token kök `.env` dosyasında `COOLIFY_TOKEN`):
`curl -X POST -H "Authorization: Bearer $COOLIFY_TOKEN" -H "Content-Type: application/json" http://127.0.0.1:8000/api/v1/deploy -d '{"uuid":"miinhqzv8vlggcdpgtiq5gwm"}'`. Derleme sunucuda yapılır ve bir dakikayı bulur.

Indexer'ın şeması, imajın kendi hesapladığı kimlikle adlanır: indekslemeyi biçimlendiren dosyaların (işleyiciler, şema,
ayar, SDK, giriş betiği, yamalar, kilit dosyası) özeti. Bu dosyalar değişmediyse yeniden yayın aynı şemayı sürdürür;
değiştiyse indexer başlangıç bloğundan yeni bir şemaya indeksler ve yetişene kadar API eskisini sunmaya devam eder
(`rdctd_live` görünümleri ancak yetişince yeni şemaya çevrilir). Eski şemalar bir sonraki başlangıçta budanır.

## Mainnet

Ayrı sunucuda aynı adımlar, şu farklarla: `NETWORK=base`, `BASE_RPC_URL` (önce `https://mainnet.base.org`, yedekte
Coinbase), alan adı mainnet API'sine. Testnet uygulamasının veritabanı ve değişkenleri taşınmaz.

## Bellek

Her servisin sabit bir üst sınırı var (compose dosyasında `mem_limit`): sınırı aşan servis tek başına yeniden başlar,
komşu projeleri takasa itmez. Sunucuya bakmak için: `free -h` ve
`docker stats --no-stream --format "{{.Name}}\t{{.MemUsage}}"`.
