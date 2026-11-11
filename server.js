import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import OpenAI from "openai";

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

app.listen(port, () => {
  console.log(`Vizi AI backend sluša na portu ${port}`);
});