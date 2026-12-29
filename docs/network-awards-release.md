# Alt bayi payları • yayın ve geri dönüş

## Yayından önce

- Doğrulanmış bir yedek alın. 106–113 dahil bekleyen geçişleri önce ayrı veritabanında deneyin. Bu sürüm eski siparişleri yeni modele taşımaz.
- API ve sipariş işleyen tüm çalışanları aynı sürüme alın. İlk kurulumda TREX_NETWORK_AWARDS kapalı kalsın. Ardından paneli güncelleyin.
- Test ortamında ilgili tüm süreçlerde TREX_NETWORK_AWARDS=enabled seçin. Yeni bir alt bayi siparişi oluşturun. Ürünlerin her birinde kökten satış sahibine kadar tüm paylar kabul edilmiş olmalı. Toptan alım, tek kademeli satış ve eksik teklif bu akışa girmez. Mevcut komisyon kuralları ayrıca kontrol edilmelidir.
- Önce test ortamında, ardından gerçek hakediş onayından önce az tutarlı kontrollü siparişle sipariş sahibini, tahsilatı, ürün adedini, bütçeyi ve ayrı ayrı bayi bakiyelerini karşılaştırın. Personel primleri ayrı hesaplanır.

## Müdür işlemi

Bayi ağı → Prim denemesi → Onay bekleyen teslimatları getir. Siparişi seçin. Kalan ürünlere ayrılan toplam bütçeyi ve varsa şirketin ek katkı sınırını TL olarak girin. Bu rakamlar müdür beyanıdır. Sistem kullanılabilir şirket bütçesini muhasebeden çekmez. Önizleme sonrasında ayrı onay bayi hakedişini kaydeder. Bu işlem banka transferi yapmaz.

Açık iadeler, tahsilat uyumsuzluğu, pasif bayi, satır değişikliği veya yetersiz bütçe varsa önce nedeni inceleyin. Başarısız işlemde elle mükerrer prim eklemeyin. Tamamlanan iade kaynak hakediş üzerinden düşülür. Daha önce çekilen tutarlar için banka iadesi yapılmaz. Negatif bakiyeleri ve itirazları ayrıca inceleyin.

## Durdurma

Tüm süreçlerde TREX_NETWORK_AWARDS ayarını kaldırıp yeniden başlatın. Yeni onaylar durur. Daha önce yeni modele bağlanan siparişleri eski modelde tekrar işlemeyin. İade ve geçmiş kayıtlar için yeni veritabanı yapısını ve uyumlu sürümü koruyun. Bekleyenleri tekrar etkinleştirmeden önce müdür kontrolüne alın.

## İtiraz ve mahsup

Bayi Primlerim bölümünden, müdür Prim denemesi bölümünden Kesintiler ve itirazlar alanını açar. İtiraz sırasında ilk kesinti geçerlidir. Müdür kabul ederse itiraz edilen hareketin tamamı önceki hakedişin dönemine göre bir kez bakiyeye eklenir. Reddedilen itiraz bakiyeyi değiştirmez. Her iki kararda da gerekçe kayıtlıdır. Eksi bakiyeyi kapatmak için ayrıca elle kesinti girmeyin. Net bakiye ile çekime uygun tutar dönem nedeniyle farklı olabilir.
