# SFTP Web — File Manager via SSH + Tailscale

Web-based SFTP file manager yang berjalan di CachyOS.  
Akses dari mana saja lewat jaringan Tailscale.

---

## Stack

- **Backend**: Node.js + Express + ssh2-sftp-client
- **Frontend**: Vanilla HTML/CSS/JS (dark terminal aesthetic)
- **Network**: Tailscale (mesh VPN, zero-config)

---

## Instalasi Cepat

```bash
git clone / copy folder ini, lalu:

sudo bash setup.sh
```

Script otomatis akan:
1. Instal Node.js dan Tailscale (jika belum ada)
2. Pasang app ke `/opt/sftp-web`
3. Daftarkan dan jalankan systemd service
4. Buka port 3000 di firewall

---

## Instalasi Manual

### 1. Install dependencies

```bash
# CachyOS / Arch Linux
sudo pacman -Sy nodejs npm tailscale

# Start Tailscale
sudo systemctl enable --now tailscaled
sudo tailscale up
```

### 2. Install app

```bash
cd sftp-web
npm install
node server.js
```

### 3. Buka browser

```
http://localhost:3000
```

---

## Konfigurasi Tailscale

### Autentikasi Tailscale

```bash
sudo tailscale up
# ikuti link autentikasi di browser
```

### Lihat IP Tailscale kamu

```bash
tailscale ip -4
# contoh: 100.x.x.x
```

### Akses dari perangkat lain

Semua perangkat di Tailscale network bisa akses:
```
http://100.x.x.x:3000
```

Gunakan IP Tailscale sebagai **Host** saat connect di UI.

---

## Cara Pakai

1. Buka `http://localhost:3000` (atau IP Tailscale)
2. Isi form **Connect**: Host, Port (default 22), Username, Password/Key
3. Klik **⚡ Connect**
4. Browse, upload drag-and-drop, download, buat folder, rename, hapus

### Tips
- **Tailscale Peers** muncul otomatis di sidebar kiri — klik untuk auto-fill host
- **Saved Hosts**: isi field "Save as" sebelum connect, untuk simpan shortcut
- **Multi-select**: klik item untuk select, lalu Download/Delete bulk dari selection bar
- **Download folder**: otomatis di-zip sebelum download

---

## Environment Variables

| Var         | Default   | Keterangan                    |
|-------------|-----------|-------------------------------|
| `PORT`      | `3000`    | Port HTTP server              |
| `BIND_HOST` | `0.0.0.0` | Bind address (set `127.0.0.1` untuk lokal-only) |

```bash
PORT=8080 node server.js
```

---

## Systemd Service

```bash
# Status
systemctl status sftp-web@$USER

# Logs
journalctl -u sftp-web@$USER -f

# Restart
systemctl restart sftp-web@$USER

# Stop
systemctl stop sftp-web@$USER
```

---

## Keamanan

- **Jangan expose port 3000 ke internet publik** — gunakan Tailscale sebagai tunnel
- Session ID disimpan di memory, tidak di disk
- Password/key tidak disimpan (hanya untuk durasi session)
- Untuk production publik, tambahkan auth middleware atau reverse proxy (Nginx + HTTPS)

### Batasi akses lokal + Tailscale saja

Edit `/etc/systemd/system/sftp-web@*.service`:
```ini
Environment=BIND_HOST=100.x.x.x  # IP Tailscale kamu
```

---

## Struktur Project

```
sftp-web/
├── server.js          # Backend API (Express)
├── package.json
├── sftp-web@.service  # Systemd unit
├── setup.sh           # Install script
└── public/
    └── index.html     # Frontend (single-file SPA)
```

---

## API Endpoints

| Method | Path                    | Keterangan              |
|--------|-------------------------|-------------------------|
| POST   | `/api/connect`          | Buat SSH session        |
| POST   | `/api/disconnect`       | Tutup session           |
| GET    | `/api/list`             | List direktori          |
| GET    | `/api/download`         | Download file           |
| GET    | `/api/download-folder`  | Download folder (ZIP)   |
| POST   | `/api/upload`           | Upload file(s)          |
| DELETE | `/api/delete`           | Hapus file/folder       |
| POST   | `/api/mkdir`            | Buat direktori          |
| POST   | `/api/rename`           | Rename/move             |
| GET    | `/api/tailscale-info`   | Info Tailscale lokal    |
