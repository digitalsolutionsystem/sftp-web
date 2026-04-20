#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════
#  SFTP-WEB Setup Script for CachyOS + Tailscale
#  Run as root or with sudo: sudo bash setup.sh
# ═══════════════════════════════════════════════════════════════════
set -e

GREEN='\033[0;32m'; AMBER='\033[0;33m'; RED='\033[0;31m'; NC='\033[0m'
log()  { echo -e "${GREEN}[✓]${NC} $*"; }
warn() { echo -e "${AMBER}[!]${NC} $*"; }
err()  { echo -e "${RED}[✕]${NC} $*"; exit 1; }

echo ""
echo "  ███████╗███████╗████████╗██████╗     ██╗    ██╗███████╗██████╗ "
echo "  ██╔════╝██╔════╝╚══██╔══╝██╔══██╗    ██║    ██║██╔════╝██╔══██╗"
echo "  ███████╗█████╗     ██║   ██████╔╝    ██║ █╗ ██║█████╗  ██████╔╝"
echo "  ╚════██║██╔══╝     ██║   ██╔═══╝     ██║███╗██║██╔══╝  ██╔══██╗"
echo "  ███████║██║        ██║   ██║         ╚███╔███╔╝███████╗██████╔╝"
echo "  ╚══════╝╚═╝        ╚═╝   ╚═╝          ╚══╝╚══╝ ╚══════╝╚═════╝ "
echo "  Web-based SFTP Manager + Tailscale  |  CachyOS"
echo ""

# ─── 1. Check root ───────────────────────────────────────────────────────────
[[ "$EUID" -ne 0 ]] && err "Run as root: sudo bash setup.sh"

# ─── 2. Detect current user ──────────────────────────────────────────────────
REAL_USER="${SUDO_USER:-$USER}"
[[ "$REAL_USER" == "root" ]] && REAL_USER=$(logname 2>/dev/null || echo "user")

# ─── 3. Install Node.js ──────────────────────────────────────────────────────
log "Checking Node.js..."
if ! command -v node &>/dev/null; then
  warn "Node.js not found, installing via pacman..."
  pacman -Sy --noconfirm nodejs npm
else
  NODE_VER=$(node --version)
  log "Node.js $NODE_VER found"
fi

# ─── 4. Install Tailscale ────────────────────────────────────────────────────
log "Checking Tailscale..."
if ! command -v tailscale &>/dev/null; then
  warn "Tailscale not found, installing via pacman..."
  pacman -Sy --noconfirm tailscale
  systemctl enable --now tailscaled
  log "Tailscale installed. Run 'sudo tailscale up' to authenticate."
else
  log "Tailscale found: $(tailscale version 2>/dev/null | head -1)"
fi

# ─── 5. Install app to /opt ──────────────────────────────────────────────────
APP_DIR="/opt/sftp-web"
log "Installing app to $APP_DIR..."
mkdir -p "$APP_DIR/public"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cp "$SCRIPT_DIR/server.js"    "$APP_DIR/"
cp "$SCRIPT_DIR/package.json" "$APP_DIR/"
cp -r "$SCRIPT_DIR/public/."  "$APP_DIR/public/"
chown -R "$REAL_USER:$REAL_USER" "$APP_DIR"

# ─── 6. Install npm dependencies ─────────────────────────────────────────────
log "Installing npm dependencies..."
cd "$APP_DIR"
sudo -u "$REAL_USER" npm install --production --silent

# ─── 7. Systemd service ──────────────────────────────────────────────────────
SERVICE_FILE="/etc/systemd/system/sftp-web@${REAL_USER}.service"
log "Installing systemd service..."
cp "$SCRIPT_DIR/sftp-web@.service" "$SERVICE_FILE"
sed -i "s|/opt/sftp-web|$APP_DIR|g" "$SERVICE_FILE"
systemctl daemon-reload
systemctl enable "sftp-web@${REAL_USER}.service"
systemctl restart "sftp-web@${REAL_USER}.service"
sleep 2

# ─── 8. Firewall / iptables (optional) ───────────────────────────────────────
log "Checking firewall..."
if command -v ufw &>/dev/null; then
  ufw allow 3000/tcp comment 'SFTP Web' 2>/dev/null || true
  log "UFW: port 3000 opened"
elif command -v firewall-cmd &>/dev/null; then
  firewall-cmd --add-port=3000/tcp --permanent 2>/dev/null || true
  firewall-cmd --reload 2>/dev/null || true
  log "firewalld: port 3000 opened"
fi

# ─── 9. Get Tailscale IP ─────────────────────────────────────────────────────
TS_IP=$(tailscale ip -4 2>/dev/null || echo "")

# ─── 10. Done ────────────────────────────────────────────────────────────────
echo ""
echo "═══════════════════════════════════════════════════════"
echo "  ✓ SFTP Web is running!"
echo ""
echo "  Local:      http://localhost:3000"
if [[ -n "$TS_IP" ]]; then
echo "  Tailscale:  http://$TS_IP:3000"
fi
echo ""
echo "  Service:    systemctl status sftp-web@${REAL_USER}"
echo "  Logs:       journalctl -u sftp-web@${REAL_USER} -f"
echo "  Stop:       systemctl stop sftp-web@${REAL_USER}"
echo "═══════════════════════════════════════════════════════"
echo ""
