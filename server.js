import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import OpenAI from "openai";

dotenv.config();

const app = express();
const port = 3001;

app.use(cors());
app.use(express.json({ limit: "10mb" }));

const apiKey = process.env.OPENAI_API_KEY;

const openai = apiKey
  ? new OpenAI({ apiKey })
  : null;

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "Vizi AI" });
});

app.post("/analyze", async (req, res) => {
  try {
    if (!openai) {
      return res.status(503).json({
        error: "AI servis nije konfiguriran."
      });
    }

    const { question, imageBase64, mimeType } = req.body ?? {};

    if (
      typeof question !== "string" ||
      question.trim().length === 0 ||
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

    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

    if (!allowedTypes.includes(mimeType)) {
      return res.status(400).json({
        error: "Format fotografije nije podržan."
      });
    }

    const imageDataUrl =
      `data:${mimeType};base64,${imageBase64}`;

    const response = await openai.responses.create({
      model: "gpt-5.5",
      instructions:
        "Ti si Vizi AI, koristan vizualni pomoćnik. " +
        "Odgovaraj jasno i prirodno na hrvatskom jeziku. " +
        "Opiši što se pouzdano može zaključiti iz slike. " +
        "Ako nisi siguran, reci to. Ne izmišljaj detalje.",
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
              image_url: imageDataUrl,
              detail: "auto"
            }
          ]
        }
      ]
    });

    res.json({
      answer: response.output_text || "Nije dobiven tekstualni odgovor."
    });
  } catch (error) {
    console.error("Vizi AI zahtjev nije uspio:", error.message);

    res.status(500).json({
      error: "Analiza nije uspjela. Pokušaj ponovno."
    });
  }
});

app.post("/device-command", async (req, res) => {
  const { uredaj, akcija, vrijednost } = req.body ?? {};
  // Podržava i pojedinačne tokene korisnika (iz headera) i tvoj glavni token (iz .env)
  const smartThingsToken = req.headers["x-smartthings-token"] || process.env.SMARTTHINGS_TOKEN;

  if (!uredaj || !akcija) {
    return res.status(400).json({ error: "Nedostaju parametri 'uredaj' ili 'akcija'." });
  }

  if (!smartThingsToken) {
    console.log("⚠️ Naredba primljena, ali SMARTTHINGS_TOKEN nije postavljen:", req.body);
    return res.status(400).json({ error: "SmartThings token nije konfiguriran na serveru." });
  }

  try {
    // 1. Dohvati sve uređaje s SmartThings računa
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

    // 2. Pronađi traženi uređaj po nazivu ili kategoriji
    const trazeniPojam = uredaj.toLowerCase();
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

    // 3. Sastavi odgovarajuću SmartThings naredbu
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

    // 4. Pošalji naredbu uređaju
    const execRes = await fetch(`https://smartthings.com/${ciljaniUredaj.deviceId}/commands`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${smartThingsToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ commands }),
    });

    const execData = await execRes.json();
    console.log(`✅ Izvršena naredba za ${ciljaniUredaj.label}:`, execData);

    res.json({
      success: true,
      uredaj: ciljaniUredaj.label,
      izvrseno: commands,
    });
  } catch (error) {
    console.error("❌ Greška pri upravljanju uređajem:", error.message);
    res.status(500).json({ error: "Greška na serveru pri slanju naredbe uređaju." });
  }
});

app.listen(port, "0.0.0.0", () => {
  console.log(`Vizi AI backend sluša na portu ${port}`);
});
