# Pazaryeri kimlik bilgileri

Pazaryeri kimlik bilgileri yalnızca Müdür hesabıyla tanımlanır. API anahtarları API sunucusunda AES-256-GCM ile şifrelenir; yönetim ekranı saklanan değerleri geri göstermez. API yanıtları ve denetim kayıtları gizli değerleri içermez.

## API şifreleme anahtarı

Render'daki TREX API servisine `MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY` adlı gizli ortam değişkeni eklenmelidir. Değer tam 32 rastgele baytın standart Base64 karşılığı veya 64 karakterlik hexadecimal değer olmalıdır. Bu anahtar olmadan API ayar kaydetmeyi reddeder; servis başlangıcını engellemez.

Anahtar bir kez kaydedildikten sonra değiştirilmemelidir. Değişmesi saklanan pazaryeri anahtarlarının çözülememesine neden olur. Yedekleme/anahtar kurtarma planı olmadan anahtarı silmeyin.

## Hepsiburada

Satıcı panelinden entegratör servis anahtarını ve mağaza API erişim bilgilerini alın. Test/sandbox hesabı ve canlı hesap bilgilerini ayrı ortamlarda saklayın. Resmî dokümanlar: [API portalı](https://developers.hepsiburada.com/tr/) ve [entegratör servis anahtarı](https://developers.hepsiburada.com/tr/companies/hepsiburada?guide=entegratore-servis-anahtari-eklemegoruntuleme&product=api-authentication&view=guide).

## N11

Mağaza panelinde **Hesabım → API Hesapları** bölümünden API Key ve API Secret oluşturun. Resmî [N11 mağaza destek yönergesi](https://magazadestek.n11.com/sss?contentId=4924&openTicket=true).

Kimlik bilgilerini kaydetmek bağlantıyı doğrulamaz ve sipariş, stok, fiyat veya ürün gönderimini etkinleştirmez. Mağaza kartındaki **Bağlantıyı dene** düğmesi yalnız salt-okunur erişim kontrolü yapar. Hepsiburada için statü bekleyen ürün sorgusu en fazla bir kayıtla sınırlandırılır; n11 için rastgele eşleşmeyecek sipariş numarasıyla sorgu yapılır ve sipariş yanıtı saklanmaz. Her iki kontrol de dış serviste değişiklik yapmaz.

Bağlantı kontrolünün başarılı olması yalnızca API kimlik bilgileriyle erişimin doğrulandığını gösterir. Sipariş içe aktarma, stok/fiyat eşitleme ve ürün gönderme ayrı geliştirme ve onay adımlarıdır; bu kontrol bunları başlatmaz. n11'in resmi belgeleri yalnızca canlı OrderService WSDL adresini tanımladığı için bu sürümde n11 için test ortamı seçeneği sunulmaz.
