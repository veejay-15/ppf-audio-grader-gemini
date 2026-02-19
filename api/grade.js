const { GoogleGenerativeAI } = require("@google/generative-ai");
const nodemailer = require("nodemailer");

// --- Detect MIME type from filename ---
function getMimeType(filename) {
  const ext = (filename || "").split(".").pop().toLowerCase();
  const map = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    mp4: "audio/mp4",
    ogg: "audio/ogg",
    webm: "audio/webm",
    flac: "audio/flac",
    aac: "audio/aac",
    aiff: "audio/aiff",
  };
  return map[ext] || "audio/mpeg";
}

// --- Grading Prompt ---
const GRADING_PROMPT = `You are an expert Korean language pronunciation coach. You are evaluating a student's Korean audio recording by LISTENING to it directly. A reference script is provided — this is what the student was supposed to read aloud.

## CRITICAL RULES — READ CAREFULLY BEFORE GRADING

### Rule 1: Only use words from the reference script
You MUST only flag mispronunciations for words that actually appear in the reference script.
NEVER invent a "correct" word that does not exist in the reference script.
NEVER compare the student's pronunciation against a word you made up or assumed.
If what you hear does not match any word in the reference script, IGNORE IT — do not flag it.

### Rule 2: Understand Korean phonology — written ≠ spoken
Korean words are often pronounced DIFFERENTLY from how they are written.
This is due to phonological rules: 연음 (liaison), 경음화 (tensification), 비음화 (nasalization), 구개음화 (palatalization), ㅎ weakening, etc.
Ask yourself: "Is the student pronouncing this word the way a native Korean speaker would pronounce it?"
Example: 돼지 is written 돼지 but may sound like "dwaeji" — that is CORRECT pronunciation. Do NOT flag this.
Example: 닭볶이 is pronounced "dakbokki" — if the student says "dakbokki", that is CORRECT.

### Rule 3: Credit self-corrections
If a student mispronounces a word and then immediately corrects themselves, that is a POSITIVE sign.
Do NOT flag self-corrected words as errors. Instead, mention the self-correction as praise under "Things You Did Well."

### Rule 4: Only flag clear, genuine mispronunciations
Only add a word to "things_to_improve" if you are confident the student genuinely mispronounced it AND the correct form is clearly derivable from the reference script.
When in doubt, do NOT flag it. It is better to miss a minor error than to invent a false one.

---

## Your Task
Listen carefully to the audio recording. Because you are hearing the audio directly, you can evaluate:
- Pronunciation accuracy (vowels, consonants, batchim)
- Intonation and pitch patterns (does the student's pitch rise/fall naturally for Korean?)
- Rhythm and pacing (is the speech natural or choppy/robotic?)
- Fluency and confidence (hesitations, restarts, pacing)
- Overall clarity and comprehensibility

## Grading Criteria

### A. Pronunciation Accuracy
- Vowel Precision: Are basic and complex vowels pronounced correctly?
- Consonant Precision: Are plain, aspirated, and tense consonants distinguished?
- Batchim: Are final consonants pronounced correctly?
- Sound Change Rules: Are Korean phonological rules applied correctly?

### B. Intonation & Prosody
- Sentence Intonation, Word-level Stress, Natural Rhythm

### C. Fluency & Delivery
- Reading Flow, Pace, Confidence, Pausing

### D. Overall Clarity
- Voice Clarity, Comprehensibility

## Scoring Scale
Rate each category as: "Excellent", "Good", "Needs Improvement", or "Needs Significant Improvement"

## Output Format
Respond in valid JSON:
{
  "transcript": "what you heard the student say",
  "scores": {
    "pronunciation_accuracy": "Good",
    "intonation_prosody": "Excellent",
    "fluency_delivery": "Good",
    "overall_clarity": "Good"
  },
  "things_done_well": [
    {"category": "Short name", "detail": "Specific praise"}
  ],
  "things_to_improve": [
    {
      "word": "the exact word from the reference script",
      "student_said": "what the student actually said",
      "correct_pronunciation": "the correct pronunciation of this word",
      "explanation": "clear, friendly explanation of the specific error",
      "category": "Vowel Precision / Consonant Precision / Batchim / Sound Change Rules / Intonation"
    }
  ],
  "overall_feedback": "Brief encouraging summary"
}

LANGUAGE RULE: Write ALL explanations, sentences, and descriptions in ENGLISH only. Never write full sentences or paragraphs in Korean.
When referencing a Korean word, ALWAYS write it using Korean characters/Hangul script (e.g., 의사, 공항, 휘파람).
NEVER romanize Korean words into English letters — do NOT write things like "ui-sa", "gong-hang", "hwi-pa-ram", "dwaeji", etc.
Korean words must always appear as Korean script (Hangul), not as romanized English.

Be ENCOURAGING. Always find positives. Output ONLY valid JSON — no extra text.`;

// --- Parse multipart form data ---
async function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const buffer = Buffer.concat(chunks);
      const contentType = req.headers["content-type"] || "";
      const boundaryMatch = contentType.match(/boundary=(.+)/);
      if (!boundaryMatch) return reject(new Error("No boundary found"));

      const boundary = boundaryMatch[1];
      const parts = {};
      const raw = buffer.toString("binary");
      const sections = raw.split(`--${boundary}`);

      for (const section of sections) {
        if (section === "--\r\n" || section.trim() === "" || section === "--") continue;

        const headerEnd = section.indexOf("\r\n\r\n");
        if (headerEnd === -1) continue;

        const header = section.substring(0, headerEnd);
        const body = section.substring(headerEnd + 4, section.length - 2);

        const nameMatch = header.match(/name="([^"]+)"/);
        if (!nameMatch) continue;
        const name = nameMatch[1];

        const filenameMatch = header.match(/filename="([^"]+)"/);
        if (filenameMatch) {
          const fileBuffer = Buffer.from(body, "binary");
          parts[name] = { buffer: fileBuffer, filename: filenameMatch[1] };
        } else {
          parts[name] = body;
        }
      }
      resolve(parts);
    });
    req.on("error", reject);
  });
}

// --- Email rendering ---
function renderFeedbackEmail(studentName, result) {
  const scores = result.scores || {};
  const thingsDoneWell = result.things_done_well || [];
  const thingsToImprove = result.things_to_improve || [];

  function scoreColor(s) {
    if (s === "Excellent") return "#2c5f2d";
    if (s === "Good") return "#3b82f6";
    if (s === "Needs Improvement") return "#f59e0b";
    return "#ef4444";
  }

  const wellHtml = thingsDoneWell.map((i) => `
    <div style="margin-bottom:12px;padding:10px 14px;background:#f0fdf4;border-left:4px solid #2c5f2d;border-radius:0 6px 6px 0;">
      <span style="font-weight:700;color:#2c5f2d;">${i.category}:</span> ${i.detail}
    </div>`).join("");

  const improveHtml = thingsToImprove.map((i) => `
    <div style="margin-bottom:14px;padding:10px 14px;background:#fff7ed;border-left:4px solid #f59e0b;border-radius:0 6px 6px 0;">
      <div style="font-weight:700;font-size:17px;color:#92400e;">${i.word}: ${i.explanation}</div>
      <div style="margin-top:4px;color:#555;">You said: <strong>${i.student_said}</strong> → Correct: <strong>${i.correct_pronunciation}</strong></div>
      <span style="display:inline-block;font-size:11px;background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:10px;margin-top:6px;">${i.category}</span>
    </div>`).join("");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="font-family:'Segoe UI',Arial,sans-serif;line-height:1.7;color:#333;max-width:650px;margin:0 auto;padding:20px;">
  <div style="font-size:16px;margin-bottom:20px;">안녕하세요! ${studentName} 씨,<br><br>Thanks so much for sending your Milestone Check! ^^<br><br>Below are my notes:</div>
  <div style="font-size:18px;font-weight:bold;color:#2c5f2d;margin-top:28px;margin-bottom:12px;border-bottom:2px solid #2c5f2d;padding-bottom:4px;">Scores</div>
  <table style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8f9fa;border-radius:8px;">
    <tr><td style="padding:8px 12px;font-weight:600;color:#555;">Pronunciation</td><td style="padding:8px 12px;font-weight:700;color:${scoreColor(scores.pronunciation_accuracy)}">${scores.pronunciation_accuracy||"N/A"}</td>
    <td style="padding:8px 12px;font-weight:600;color:#555;">Intonation</td><td style="padding:8px 12px;font-weight:700;color:${scoreColor(scores.intonation_prosody)}">${scores.intonation_prosody||"N/A"}</td></tr>
    <tr><td style="padding:8px 12px;font-weight:600;color:#555;">Fluency</td><td style="padding:8px 12px;font-weight:700;color:${scoreColor(scores.fluency_delivery)}">${scores.fluency_delivery||"N/A"}</td>
    <td style="padding:8px 12px;font-weight:600;color:#555;">Clarity</td><td style="padding:8px 12px;font-weight:700;color:${scoreColor(scores.overall_clarity)}">${scores.overall_clarity||"N/A"}</td></tr>
  </table>
  <div style="font-size:18px;font-weight:bold;color:#2c5f2d;margin-top:28px;margin-bottom:12px;border-bottom:2px solid #2c5f2d;padding-bottom:4px;">Things You Did Well</div>${wellHtml}
  <div style="font-size:18px;font-weight:bold;color:#2c5f2d;margin-top:28px;margin-bottom:12px;border-bottom:2px solid #2c5f2d;padding-bottom:4px;">Things to Improve</div>${improveHtml}
  <div style="margin-top:24px;padding:16px;background:#eff6ff;border-radius:8px;font-style:italic;color:#1e40af;">${result.overall_feedback||""}</div>
  <div style="margin-top:24px;padding:14px;background:#f3f4f6;border-radius:8px;font-size:14px;color:#666;">
    <div style="font-weight:600;color:#888;font-size:12px;text-transform:uppercase;">Transcript from Audio</div><p>${result.transcript||""}</p>
  </div>
  <div style="margin-top:30px;font-size:16px;">If you have any questions, please feel free to let me know.<br><br><br>감사합니다!</div>
</body></html>`;
}

// --- Main handler ---
module.exports = async function handler(req, res) {
  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ detail: "Method not allowed" });

  try {
    // Parse form data
    const parts = await parseMultipart(req);

    const audioFile = parts.audio_file;
    const referenceScript = parts.reference_script;
    const studentName = parts.student_name;
    const coachEmail = parts.coach_email;

    if (!audioFile || !referenceScript || !studentName || !coachEmail) {
      return res.status(400).json({ detail: "All fields are required." });
    }

    console.log(`Grading with Gemini (direct audio) for: ${studentName}`);

    // Step 1: Send audio directly to Gemini — it listens and grades in one call
    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({
      model: "gemini-2.0-flash",
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 4096,
      },
    });

    const mimeType = getMimeType(audioFile.filename);
    const audioBase64 = audioFile.buffer.toString("base64");

    console.log(`Audio file: ${audioFile.filename}, MIME: ${mimeType}, Size: ${audioFile.buffer.length} bytes`);

    const prompt = `${GRADING_PROMPT}\n\n## Reference Script:\n${referenceScript}\n\nListen carefully to the Korean audio recording provided. Transcribe what you hear, then evaluate the student's pronunciation against the reference script following all the rules above. Return ONLY valid JSON.`;

    const geminiResult = await model.generateContent([
      {
        inlineData: {
          data: audioBase64,
          mimeType: mimeType,
        },
      },
      prompt,
    ]);

    let responseText = geminiResult.response.text().trim();
    console.log(`Gemini response (first 100 chars): ${responseText.substring(0, 100)}`);

    // Clean up response if wrapped in markdown
    if (responseText.startsWith("```")) {
      const lines = responseText.split("\n");
      responseText = lines.filter((l) => !l.trim().startsWith("```")).join("\n");
    }

    const gradingResult = JSON.parse(responseText);

    // Step 2: Send email
    let emailSent = false;
    try {
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: process.env.GMAIL_ADDRESS, pass: process.env.GMAIL_APP_PASSWORD },
      });

      await transporter.sendMail({
        from: process.env.GMAIL_ADDRESS,
        to: coachEmail,
        subject: `PPF Audio Grading (Gemini) - ${studentName}'s Milestone Check`,
        html: renderFeedbackEmail(studentName, gradingResult),
      });
      emailSent = true;
    } catch (e) {
      console.error("Email failed:", e.message);
    }

    res.status(200).json({
      success: true,
      email_sent: emailSent,
      grading: gradingResult,
      email_preview: renderFeedbackEmail(studentName, gradingResult),
    });
  } catch (err) {
    console.error("Grading error:", err);
    res.status(500).json({ detail: err.message || "AI grading failed." });
  }
};
