const express = require('express');
const multer = require('multer');
const cors = require('cors');
const SftpClient = require('ssh2-sftp-client');
const archiver = require('archiver');
const path = require('path');
const fs = require('fs');
const os = require('os');

const app = express();
const PORT = process.env.PORT || 3000;
const BIND_HOST = process.env.BIND_HOST || '0.0.0.0';

// In-memory session store: sessionId -> sftp config
const sessions = new Map();
// Active SFTP connections: sessionId -> SftpClient
const connections = new Map();

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Multer: temp upload dir
const upload = multer({ dest: os.tmpdir() });

// ─── Helper: get or create SFTP connection ────────────────────────────────────
async function getConn(sessionId) {
  if (connections.has(sessionId)) {
    const conn = connections.get(sessionId);
    try {
      await conn.list('/'); // ping
      return conn;
    } catch {
      connections.delete(sessionId);
    }
  }
  const cfg = sessions.get(sessionId);
  if (!cfg) throw new Error('Session not found. Please reconnect.');

  const sftp = new SftpClient();
  const connectOpts = {
    host: cfg.host,
    port: cfg.port || 22,
    username: cfg.username,
    readyTimeout: 15000,
    retries: 1,
  };

  if (cfg.authType === 'password') {
    connectOpts.password = cfg.password;
  } else if (cfg.authType === 'key') {
    connectOpts.privateKey = cfg.privateKey;
    if (cfg.passphrase) connectOpts.passphrase = cfg.passphrase;
  }

  await sftp.connect(connectOpts);
  connections.set(sessionId, sftp);
  return sftp;
}

// ─── Route: Connect ────────────────────────────────────────────────────────────
app.post('/api/connect', async (req, res) => {
  const { host, port, username, authType, password, privateKey, passphrase } = req.body;
  if (!host || !username) return res.status(400).json({ error: 'host and username required' });

  const sessionId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const cfg = { host, port: parseInt(port) || 22, username, authType, password, privateKey, passphrase };
  sessions.set(sessionId, cfg);

  try {
    await getConn(sessionId);
    res.json({ sessionId, message: `Connected to ${username}@${host}` });
  } catch (err) {
    sessions.delete(sessionId);
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Disconnect ─────────────────────────────────────────────────────────
app.post('/api/disconnect', async (req, res) => {
  const { sessionId } = req.body;
  if (connections.has(sessionId)) {
    try { await connections.get(sessionId).end(); } catch {}
    connections.delete(sessionId);
  }
  sessions.delete(sessionId);
  res.json({ message: 'Disconnected' });
});

// ─── Route: List directory ─────────────────────────────────────────────────────
app.get('/api/list', async (req, res) => {
  const { sessionId, path: dirPath = '/' } = req.query;
  try {
    const sftp = await getConn(sessionId);
    const items = await sftp.list(dirPath);
    const formatted = items.map(item => ({
      name: item.name,
      type: item.type === 'd' ? 'directory' : item.type === 'l' ? 'symlink' : 'file',
      size: item.size,
      modified: item.modifyTime,
      permissions: item.rights,
      owner: item.owner,
    }));
    // Sort: dirs first, then files
    formatted.sort((a, b) => {
      if (a.type === 'directory' && b.type !== 'directory') return -1;
      if (a.type !== 'directory' && b.type === 'directory') return 1;
      return a.name.localeCompare(b.name);
    });
    res.json({ path: dirPath, items: formatted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Download file ──────────────────────────────────────────────────────
app.get('/api/download', async (req, res) => {
  const { sessionId, path: filePath } = req.query;
  if (!filePath) return res.status(400).json({ error: 'path required' });

  try {
    const sftp = await getConn(sessionId);
    const stat = await sftp.stat(filePath);
    const filename = path.basename(filePath);

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
    res.setHeader('Content-Type', 'application/octet-stream');
    if (stat.size) res.setHeader('Content-Length', stat.size);

    const readStream = sftp.createReadStream(filePath);
    readStream.pipe(res);
    readStream.on('error', err => {
      if (!res.headersSent) res.status(500).json({ error: err.message });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Download folder as ZIP ────────────────────────────────────────────
app.get('/api/download-folder', async (req, res) => {
  const { sessionId, path: folderPath } = req.query;
  if (!folderPath) return res.status(400).json({ error: 'path required' });

  try {
    const sftp = await getConn(sessionId);
    const folderName = path.basename(folderPath);

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(folderName)}.zip"`);
    res.setHeader('Content-Type', 'application/zip');

    const archive = archiver('zip', { zlib: { level: 5 } });
    archive.pipe(res);

    async function addDir(remotePath, archivePath) {
      const items = await sftp.list(remotePath);
      for (const item of items) {
        const rp = remotePath.endsWith('/') ? remotePath + item.name : remotePath + '/' + item.name;
        const ap = archivePath ? archivePath + '/' + item.name : item.name;
        if (item.type === 'd') {
          await addDir(rp, ap);
        } else {
          const stream = sftp.createReadStream(rp);
          archive.append(stream, { name: ap });
          await new Promise((resolve, reject) => {
            stream.on('end', resolve);
            stream.on('error', reject);
          });
        }
      }
    }

    await addDir(folderPath, folderName);
    archive.finalize();
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// ─── Route: Upload file(s) ─────────────────────────────────────────────────────
app.post('/api/upload', upload.array('files'), async (req, res) => {
  const { sessionId, path: destDir } = req.body;
  if (!req.files?.length) return res.status(400).json({ error: 'No files uploaded' });

  try {
    const sftp = await getConn(sessionId);
    const results = [];

    for (const file of req.files) {
      const remotePath = (destDir.endsWith('/') ? destDir : destDir + '/') + file.originalname;
      await sftp.put(file.path, remotePath);
      fs.unlinkSync(file.path); // cleanup temp
      results.push({ name: file.originalname, status: 'ok', remotePath });
    }

    res.json({ uploaded: results });
  } catch (err) {
    // cleanup temps on error
    if (req.files) req.files.forEach(f => { try { fs.unlinkSync(f.path); } catch {} });
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Delete file/dir ────────────────────────────────────────────────────
app.delete('/api/delete', async (req, res) => {
  const { sessionId, path: targetPath, type } = req.body;
  try {
    const sftp = await getConn(sessionId);
    if (type === 'directory') {
      await sftp.rmdir(targetPath, true); // recursive
    } else {
      await sftp.delete(targetPath);
    }
    res.json({ message: `Deleted: ${targetPath}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Create directory ───────────────────────────────────────────────────
app.post('/api/mkdir', async (req, res) => {
  const { sessionId, path: dirPath } = req.body;
  try {
    const sftp = await getConn(sessionId);
    await sftp.mkdir(dirPath, true);
    res.json({ message: `Directory created: ${dirPath}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Rename/move ────────────────────────────────────────────────────────
app.post('/api/rename', async (req, res) => {
  const { sessionId, oldPath, newPath } = req.body;
  try {
    const sftp = await getConn(sessionId);
    await sftp.rename(oldPath, newPath);
    res.json({ message: 'Renamed successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Get file info/stat ─────────────────────────────────────────────────
app.get('/api/stat', async (req, res) => {
  const { sessionId, path: filePath } = req.query;
  try {
    const sftp = await getConn(sessionId);
    const stat = await sftp.stat(filePath);
    res.json(stat);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Route: Get Tailscale info ─────────────────────────────────────────────────
app.get('/api/tailscale-info', async (req, res) => {
  const { exec } = require('child_process');
  exec('tailscale status --json 2>/dev/null || tailscale ip -4 2>/dev/null', (err, stdout) => {
    if (err) return res.json({ available: false });
    try {
      const data = JSON.parse(stdout);
      const self = data.Self;
      res.json({
        available: true,
        hostname: self?.HostName || '',
        ip: self?.TailscaleIPs?.[0] || '',
        peers: Object.values(data.Peer || {}).map(p => ({
          hostname: p.HostName,
          ip: p.TailscaleIPs?.[0],
          online: p.Online,
          os: p.OS,
        }))
      });
    } catch {
      res.json({ available: true, ip: stdout.trim() });
    }
  });
});

// ─── Serve frontend ────────────────────────────────────────────────────────────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, BIND_HOST, () => {
  console.log(`\n╔════════════════════════════════════════╗`);
  console.log(`║   SFTP Web — running on port ${PORT}      ║`);
  console.log(`║   http://localhost:${PORT}                 ║`);
  console.log(`╚════════════════════════════════════════╝\n`);
});
