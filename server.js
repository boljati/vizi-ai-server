import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import OpenAI from "openai";
import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import multer from "multer";

dotenv.config();

const app = express();
const port =process.env.PORT ||  3001;

app.use(cors());
app.use(express.json({ limit: "10mb" }));

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "Vizi AI" });
});

app.post("/analyze", async (req, res) => {
  try {
    if (!openai) {
      return res.status(503).json({
        error: "AI servis nije konfiguriran. Provjeri server/.env."
      });
    }

    const { question, imageBase64, mimeType } = req.body ?? {};

    if (
      typeof question !== "string" ||
      !question.trim() ||
      question.length > 1000
    ) {
      return res.status(400).json({
        error: "Unesi pitanje do 1000 znakova."
      });
    }

    if (
      typeof imageBase64 !== "string" ||
      imageBase64.length === 0 ||
      imageBase64.length > 8_000_000
    ) {
      return res.status(400).json({
        error: "Fotografija nedostaje ili je prevelika."
      });
    }

    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp"
    ];

    if (!allowedTypes.includes(mimeType)) {
      return res.status(400).json({
        error: "Podržani formati su JPG, PNG i WEBP."
      });
    }

    const imageUrl =
      `data:${mimeType};base64,${imageBase64}`;

    const response = await openai.responses.create({
      model: "gpt-4.1-mini",
      instructions:
        "Ti si Vizi AI, vizualni pomoćnik. " +
        "Odgovaraj jasno i prirodno na hrvatskom jeziku. " +
        "Objasni što se može zaključiti iz fotografije. " +
        "Ako nešto nije jasno, reci da nisi siguran. " +
        "Nemoj izmišljati detalje.",
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: question.trim()
            },
            {
              type: "input_image",
              image_url: imageUrl,
              detail: "auto"
            }
          ]
        }
      ]
    });

    return res.json({
      answer: response.output_text ||
        "AI nije vratio tekstualni odgovor."
    });
  } catch (error) {
    console.error("AI analiza nije uspjela:", error.message);

    return res.status(500).json({
      error: "Analiza nije uspjela. Provjeri vezu i API postavke."
    });
  }
});

const upload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

app.post("/make-video", upload.single("image"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Nedostaje slika." });

  const inPath = req.file.path;
  const outPath = path.join(os.tmpdir(), `vizi_${Date.now()}.mp4`);
  const trajanje = Math.min(Math.max(Number(req.body?.trajanje) || 6, 3), 12);
  const fps = 30;
  const frames = trajanje * fps;

  const vf = [
    "scale=1080:1920:force_original_aspect_ratio=increase",
    "crop=1080:1920",
    `zoompan=z='min(zoom+0.0008,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1080x1920:fps=${fps}`,
    "format=yuv420p",
  ].join(",");

  const ocisti = () => {
    fs.unlink(inPath, () => {});
    fs.unlink(outPath, () => {});
  };

  execFile(
    "ffmpeg",
    [
      "-y",
      "-loop", "1",
      "-i", inPath,
      "-vf", vf,
      "-t", String(trajanje),
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-movflags", "+faststart",
      outPath,
    ],
    { timeout: 60000 },
    (err) => {
      if (err) {
        console.error("FFmpeg greška:", err.message);
        ocisti();
        return res.status(500).json({ error: "FFmpeg obrada nije uspjela." });
      }
      res.sendFile(outPath, () => ocisti());
    }
  );
});

app.post("/device-command", async (req, res) => {
  const { uredaj, akcija, vrijednost } = req.body ?? {};
  const smartThingsToken =
    req.headers["x-smartthings-token"] || process.env.SMARTTHINGS_TOKEN;

  if (!uredaj || !akcija) {
    return res.status(400).json({ error: "Nedostaju parametri 'uredaj' ili 'akcija'." });
  }

  if (!smartThingsToken) {
    return res.status(400).json({ error: "SmartThings token nije konfiguriran na serveru." });
  }

  try {
    const devicesRes = await fetch("https://smartthings.com", {
      headers: { Authorization: `Bearer ${smartThingsToken}` },
    });

    if (!devicesRes.ok) {
      return res.status(401).json({ error: "Neispravan ili istekao SmartThings token." });
    }

    const devicesData = await devicesRes.json();
    const sviUredaji = devicesData.items || [];

    if (sviUredaji.length === 0) {
      return res.status(404).json({ error: "Nema povezanih uređaja na SmartThings računu." });
    }

    const trazeniPojam = String(uredaj).toLowerCase();
    const ciljaniUredaj = sviUredaji.find((d) => {
      const naziv = (d.label || d.name || "").toLowerCase();
      const tip = (d.components?.[0]?.categories?.[0]?.name || "").toLowerCase();

      if (trazeniPojam.includes("klima") && (naziv.includes("klima") || naziv.includes("gree") || tip.includes("airconditioner"))) return true;
      if (trazeniPojam.includes("svjetlo") && (naziv.includes("svjetlo") || naziv.includes("lampa") || tip.includes("light"))) return true;
      if (trazeniPojam.includes("bojler") && (naziv.includes("bojler") || naziv.includes("uticnica") || tip.includes("switch"))) return true;
      if (trazeniPojam.includes("zvucnik") && (naziv.includes("zvucnik") || naziv.includes("tv") || tip.includes("speaker"))) return true;

      return naziv.includes(trazeniPojam);
    });

    if (!ciljaniUredaj) {
      return res.status(404).json({ error: `Uređaj '${uredaj}' nije pronađen.` });
    }

    const commands = [];

    if (akcija === "on") {
      commands.push({ component: "main", capability: "switch", command: "on" });
    } else if (akcija === "off") {
      commands.push({ component: "main", capability: "switch", command: "off" });
    } else if (akcija === "set" && vrijednost !== null && vrijednost !== undefined) {
      if (trazeniPojam.includes("klima")) {
        commands.push({ component: "main", capability: "switch", command: "on" });
        commands.push({
          component: "main",
          capability: "thermostatCoolingSetpoint",
          command: "setCoolingSetpoint",
          arguments: [Number(vrijednost)],
        });
      } else if (trazeniPojam.includes("svjetlo")) {
        commands.push({ component: "main", capability: "switch", command: "on" });
        commands.push({
          component: "main",
          capability: "switchLevel",
          command: "setLevel",
          arguments: [Number(vrijednost)],
        });
      } else if (trazeniPojam.includes("zvucnik")) {
        commands.push({
          component: "main",
          capability: "audioVolume",
          command: "setVolume",
          arguments: [Number(vrijednost)],
        });
      }
    }

    if (commands.length === 0) {
      return res.status(400).json({ error: "Nepoznata akcija za odabrani uređaj." });
    }

    const execRes = await fetch(
      `https://smartthings.com{ciljaniUredaj.deviceId}/commands`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${smartThingsToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ commands }),
      }
    );

    const execData = await execRes.json().catch(() => ({}));
    if (!execRes.ok) {
      return res.status(execRes.status).json({
        error: execData.error?.message || "SmartThings je odbio naredbu.",
      });
    }

    return res.json({
      success: true,
      uredaj: ciljaniUredaj.label,
      izvrseno: commands,
    });
  } catch (error) {
    console.error("Greška pri upravljanju uređajem:", error.message);
    return res.status(500).json({ error: "Greška na serveru pri slanju naredbe uređaju." });
  }
});

app.listen(port, "0.0.0.0", () => {
  console.log(`Vizi AI backend sluša na portu ${port}`);
});
