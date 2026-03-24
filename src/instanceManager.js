const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeInMemoryStore,
} = require("@whiskeysockets/baileys");
const pino = require("pino");
const QRCode = require("qrcode");
const axios = require("axios");
const path = require("path");
const fs = require("fs");

const SESSIONS_DIR = path.join(__dirname, "..", "sessions");
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const logger = pino({ level: "silent" });

class InstanceManager {
  constructor() {
    /** @type {Map<string, { socket: any, status: string, qr: string|null, webhookUrl: string|null }>} */
    this.instances = new Map();
  }

  async createInstance(name, webhookUrl = null) {
    // Si ya existe y está conectada, devolver estado actual
    if (this.instances.has(name)) {
      const inst = this.instances.get(name);
      if (inst.status === "open") return { status: "open", alreadyConnected: true };
      // Si está cargando, devolver qr si ya está disponible
      if (inst.qr) return { status: "connecting", base64: inst.qr };
    }

    // Inicializar instancia
    this.instances.set(name, { socket: null, status: "connecting", qr: null, webhookUrl });

    const sessionDir = path.join(SESSIONS_DIR, name);
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: ["BellezaTurno", "Chrome", "1.0"],
    });

    const inst = this.instances.get(name);
    inst.socket = sock;

    // Guardar credenciales al actualizarse
    sock.ev.on("creds.update", saveCreds);

    // Manejar QR
    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const base64 = await QRCode.toDataURL(qr);
          inst.qr = base64;
          inst.status = "connecting";
          console.log(`[${name}] QR generado`);
        } catch (e) {
          console.error(`[${name}] Error generando QR:`, e);
        }
      }

      if (connection === "open") {
        inst.status = "open";
        inst.qr = null;
        console.log(`[${name}] ✅ Conectado`);
      }

      if (connection === "close") {
        const code = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        console.log(`[${name}] Desconectado (código: ${code}). Reconectar: ${shouldReconnect}`);
        inst.status = "close";
        if (shouldReconnect) {
          // Reconectar automáticamente
          setTimeout(() => this.createInstance(name, inst.webhookUrl), 5000);
        } else {
          // Logged out: limpiar sesión
          this.deleteInstance(name);
        }
      }
    });

    // Recibir mensajes y reenviar al webhook
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      const webhookTarget = inst.webhookUrl || process.env.WEBHOOK_URL;
      if (!webhookTarget) return;

      for (const msg of messages) {
        if (msg.key.fromMe) continue; // Ignorar mensajes propios
        try {
          await axios.post(webhookTarget, {
            instance: name,
            data: { key: msg.key, message: msg.message, pushName: msg.pushName }
          }, { timeout: 10000 });
        } catch (e) {
          console.error(`[${name}] Error enviando webhook:`, e.message);
        }
      }
    });

    // Esperar hasta 20s para obtener el QR inicial
    await new Promise((resolve) => {
      const check = setInterval(() => {
        const current = this.instances.get(name);
        if (current?.qr || current?.status === "open") {
          clearInterval(check);
          resolve();
        }
      }, 500);
      setTimeout(() => { clearInterval(check); resolve(); }, 20000);
    });

    const current = this.instances.get(name);
    if (current?.status === "open") return { status: "open" };
    if (current?.qr) return { status: "connecting", base64: current.qr };
    return { status: "connecting", base64: null };
  }

  getQR(name) {
    return this.instances.get(name)?.qr || null;
  }

  getStatus(name) {
    return this.instances.get(name)?.status || "close";
  }

  async sendText(name, number, text) {
    const inst = this.instances.get(name);
    if (!inst?.socket) throw new Error(`Instancia "${name}" no encontrada`);
    if (inst.status !== "open") throw new Error(`Instancia "${name}" no está conectada`);

    // Formatear número: agregar @s.whatsapp.net si no tiene dominio
    const jid = number.includes("@") ? number : `${number.replace(/\D/g, "")}@s.whatsapp.net`;
    await inst.socket.sendMessage(jid, { text });
  }

  async deleteInstance(name) {
    const inst = this.instances.get(name);
    if (inst?.socket) {
      try { await inst.socket.logout(); } catch (_) {}
      try { inst.socket.end(); } catch (_) {}
    }
    this.instances.delete(name);

    // Borrar archivos de sesión
    const sessionDir = path.join(SESSIONS_DIR, name);
    if (fs.existsSync(sessionDir)) fs.rmSync(sessionDir, { recursive: true, force: true });
  }

  // Restaurar instancias con sesión guardada al iniciar el servidor
  async restoreAll() {
    if (!fs.existsSync(SESSIONS_DIR)) return;
    const dirs = fs.readdirSync(SESSIONS_DIR);
    for (const name of dirs) {
      const sessionDir = path.join(SESSIONS_DIR, name);
      if (fs.statSync(sessionDir).isDirectory()) {
        console.log(`[restore] Restaurando instancia: ${name}`);
        this.createInstance(name).catch(console.error);
      }
    }
  }
}

const instanceManager = new InstanceManager();

// Restaurar sesiones previas al arrancar
instanceManager.restoreAll().catch(console.error);

module.exports = { instanceManager };
