# ============================================
# Camera Replay System - Otomatik Kurulum
# ============================================
Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Camera Replay System - Kurulum" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

$toolsDir = Join-Path $PSScriptRoot "tools"
if (!(Test-Path $toolsDir)) { New-Item -ItemType Directory -Path $toolsDir | Out-Null }

# --- FFmpeg ---
$ffmpegPath = Join-Path $toolsDir "ffmpeg.exe"
if (Test-Path $ffmpegPath) {
    Write-Host "[OK] FFmpeg zaten kurulu." -ForegroundColor Green
} else {
    Write-Host "[1/3] FFmpeg indiriliyor..." -ForegroundColor Yellow
    $zipPath = Join-Path $toolsDir "ffmpeg.zip"
    Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $zipPath -UseBasicParsing
    Write-Host "      Cikartiliyor..." -ForegroundColor Yellow
    $tempDir = Join-Path $toolsDir "ffmpeg-temp"
    Expand-Archive -Path $zipPath -DestinationPath $tempDir -Force
    $ffDir = Get-ChildItem $tempDir -Directory | Select-Object -First 1
    Copy-Item "$($ffDir.FullName)\bin\ffmpeg.exe" $ffmpegPath
    Copy-Item "$($ffDir.FullName)\bin\ffprobe.exe" (Join-Path $toolsDir "ffprobe.exe")
    Remove-Item $tempDir -Recurse -Force
    Remove-Item $zipPath -Force
    Write-Host "[OK] FFmpeg kuruldu." -ForegroundColor Green
}

# --- MediaMTX ---
$mediamtxPath = Join-Path $toolsDir "mediamtx.exe"
if (Test-Path $mediamtxPath) {
    Write-Host "[OK] MediaMTX zaten kurulu." -ForegroundColor Green
} else {
    Write-Host "[2/3] MediaMTX indiriliyor..." -ForegroundColor Yellow
    $zipPath = Join-Path $toolsDir "mediamtx.zip"
    Invoke-WebRequest -Uri "https://github.com/bluenviron/mediamtx/releases/download/v1.12.2/mediamtx_v1.12.2_windows_amd64.zip" -OutFile $zipPath -UseBasicParsing
    Expand-Archive -Path $zipPath -DestinationPath $toolsDir -Force
    Remove-Item $zipPath -Force
    Write-Host "[OK] MediaMTX kuruldu." -ForegroundColor Green
}

# --- npm install ---
Write-Host "[3/3] Node.js bagimliliklari kuruluyor..." -ForegroundColor Yellow
Set-Location $PSScriptRoot
npm install
Write-Host "[OK] Bagimliliklar kuruldu." -ForegroundColor Green

# --- Firewall ---
Write-Host ""
Write-Host "Guvenlik duvari kurali ekleniyor (Admin gerekebilir)..." -ForegroundColor Yellow
try {
    netsh advfirewall firewall add rule name="MediaMTX RTSP" dir=in action=allow protocol=TCP localport=8554 2>$null
    netsh advfirewall firewall add rule name="Replay Web" dir=in action=allow protocol=TCP localport=3000 2>$null
    Write-Host "[OK] Guvenlik duvari kurallari eklendi." -ForegroundColor Green
} catch {
    Write-Host "[!] Guvenlik duvari icin PowerShell'i yonetici olarak calistirin." -ForegroundColor Red
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host "  Kurulum tamamlandi!" -ForegroundColor Green
Write-Host "  Baslatmak icin: node server.js" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host ""
