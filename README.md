# 🎬 Camera Replay System

IP kameralardan geriye dönük replay oluşturup RTSP olarak yayınlayan web tabanlı sistem. Futbol/spor maçlarında hakem kararları için instant replay yapmak amacıyla tasarlanmıştır.

## Özellikler

- 📷 4 IP kamera desteği (Hikvision RTSP)
- 🔄 Sürekli buffer (son 5 dakika disk üzerinde)
- ⚡ MJPEG canlı önizleme (~1s gecikme)
- 🎬 Tek tuşla replay oluşturma (5s, 10s, 15s, 30s, 60s)
- 📺 RTSP çıkış - OBS/VLC ile alınabilir
- 🔁 Replay döngüde oynar (DURDUR'a basana kadar)
- 💾 Replay dosyaları kalıcı olarak kaydedilir
- ⌨️ Klavye kısayolları (1-4: replay, Esc: durdur)

## Gereksinimler

- **Windows 10/11**
- **Node.js** v18+ ([nodejs.org](https://nodejs.org))
- İnternet bağlantısı (ilk kurulum için)

## Kurulum

```powershell
# 1. Repoyu klonla
git clone https://github.com/KULLANICI/camera-replay-system.git
cd camera-replay-system

# 2. Otomatik kurulum (FFmpeg + MediaMTX + npm)
# PowerShell'i YÖNETİCİ olarak aç ve çalıştır:
powershell -ExecutionPolicy Bypass -File setup.ps1

# 3. Sunucuyu başlat
node server.js
```

## Kullanım

1. Tarayıcıda `http://localhost:3000` aç
2. ⚙️ Ayarlar'dan kamera bilgilerini gir:
   - **RTSP URL:** `rtsp://KAMERA_IP:554/Streaming/Channels/101`
   - **Kullanıcı adı / Şifre**
   - Toggle ile kamerayı **aktif** et
3. **Kaydet ve Başlat** butonuna bas
4. Süre seç (5s-60s) → **REPLAY** butonuna bas
5. OBS'de Media Source ekle: `rtsp://SUNUCU_IP:8554/replay`

## Klavye Kısayolları

| Tuş | İşlem |
|-----|-------|
| `1` | Kamera 1 Replay |
| `2` | Kamera 2 Replay |
| `3` | Kamera 3 Replay |
| `4` | Kamera 4 Replay |
| `Esc` | Replay Durdur |

## OBS Ayarları (Mac/Windows)

1. **Sources** → **+** → **Media Source**
2. **Local File** kutusunu kaldır
3. **Input:** `rtsp://SUNUCU_IP:8554/replay`
4. Replay butonuna basıldığında görüntü otomatik gelir

## Dosya Yapısı

```
replay-system/
├── server.js          # Backend sunucu
├── config.json        # Kamera yapılandırması
├── setup.ps1          # Otomatik kurulum scripti
├── public/
│   ├── index.html     # Web arayüzü
│   ├── style.css      # Stiller
│   └── app.js         # Frontend JS
├── tools/             # FFmpeg & MediaMTX (setup ile indirilir)
├── buffer/            # Geçici video segmentleri
└── saved_replays/     # Kalıcı replay dosyaları
```

## Notlar

- Buffer varsayılan 5 dakika, ayarlardan değiştirilebilir
- 4 kamera × 1080p ≈ saatte ~3.6 GB buffer disk kullanımı (sabit, büyümez)
- `saved_replays/` klasörü kalıcıdır, replay dosyalarını kendiniz yönetin
