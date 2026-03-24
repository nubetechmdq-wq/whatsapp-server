require("dotenv").config();
const express = require("express");
const { instanceManager } = require("./instanceManager");

const app = express();
app.use(express.json());

const API_KEY = process.env.API_KEY || "changeme";

// Middleware de autenticación
function auth(req, res, next) {
  const key = req.headers["apikey"] || req.headers["x-api-key"];
  if (key !== API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

// ─── RUTAS ──────────────────────────────────────────────

// POST /instance/create  →  crear instancia y devolver QR
app.post("/instance/create", auth, async (req, res) => {
  const { instanceName, webhookUrl } = req.body;
  if (!instanceName) return res.status(400).json({ error: "instanceName is required" });

  try {
    const result = await instanceManager.createInstance(instanceName, webhookUrl);
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /instance/qr/:name  →  obtener QR base64 actualizado
app.get("/instance/qr/:name", auth, async (req, res) => {
  const qr = instanceManager.getQR(req.params.name);
  if (!qr) return res.status(404).json({ error: "QR not available" });
  res.json({ base64: qr });
});

// GET /instance/status/:name  →  estado de conexión
app.get("/instance/status/:name", auth, (req, res) => {
  const status = instanceManager.getStatus(req.params.name);
  res.json({ instance: { state: status } });
});

// DELETE /instance/delete/:name  →  cerrar y borrar instancia
app.delete("/instance/delete/:name", auth, async (req, res) => {
  await instanceManager.deleteInstance(req.params.name);
  res.json({ success: true });
});

// POST /send/text  →  enviar mensaje de texto
app.post("/send/text", auth, async (req, res) => {
  const { instanceName, number, text } = req.body;
  if (!instanceName || !number || !text) {
    return res.status(400).json({ error: "instanceName, number y text son requeridos" });
  }
  try {
    await instanceManager.sendText(instanceName, number, text);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /health
app.get("/health", (req, res) => res.json({ ok: true }));

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`✅ WhatsApp server corriendo en puerto ${PORT}`));
