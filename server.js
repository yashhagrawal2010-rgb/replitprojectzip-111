import express from "express";
import { readFileSync } from "fs";
import OpenAI from "openai";
import pg from "pg";
import bcrypt from "bcryptjs";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";

const config = JSON.parse(readFileSync("./config.json", "utf8"));
const app = express();
app.use(express.json());
app.use(express.static("public"));

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const PgStore = connectPgSimple(session);
app.set("trust proxy", 1);
app.use(
  session({
    store: new PgStore({ pool, createTableIfMissing: true }),
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    },
  })
);

app.get("/chat", (req, res) => {
  res.sendFile("chat.html", { root: "public" });
});
app.get("/signup", (req, res) => res.sendFile("signup.html", { root: "public" }));
app.get("/login", (req, res) => res.sendFile("login.html", { root: "public" }));

/* ===== Auth ===== */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Ensure the users table exists (fresh environments)
async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      first_name VARCHAR(100) NOT NULL,
      last_name VARCHAR(100) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      dob DATE,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

// Regenerate the session before storing identity (prevents session fixation)
function loginSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = userId;
      resolve();
    });
  });
}

app.post("/api/signup", async (req, res) => {
  try {
    const { email, firstName, lastName, password, dob } = req.body || {};
    if (!email || !EMAIL_RE.test(email)) return res.status(400).json({ error: "Please enter a valid email address." });
    if (!firstName?.trim() || !lastName?.trim()) return res.status(400).json({ error: "First and last name are required." });
    if (!password || password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
    if (!dob || isNaN(Date.parse(dob))) return res.status(400).json({ error: "Please enter a valid date of birth." });
    if (new Date(dob) > new Date()) return res.status(400).json({ error: "Date of birth can't be in the future." });

    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (email, first_name, last_name, password_hash, dob)
       VALUES (LOWER($1), $2, $3, $4, $5)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, email, first_name, last_name`,
      [email.trim(), firstName.trim(), lastName.trim(), hash, dob]
    );
    if (!result.rows.length) return res.status(409).json({ error: "An account with that email already exists." });

    const user = result.rows[0];
    await loginSession(req, user.id);
    res.json({ user: { id: user.id, email: user.email, firstName: user.first_name, lastName: user.last_name } });
  } catch (err) {
    console.error("Error in /api/signup:", err.message);
    res.status(500).json({ error: "Could not create your account. Please try again." });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: "Email and password are required." });
    const result = await pool.query(
      "SELECT id, email, first_name, last_name, password_hash FROM users WHERE email = LOWER($1)",
      [email.trim()]
    );
    const user = result.rows[0];
    const ok = user && (await bcrypt.compare(password, user.password_hash));
    if (!ok) return res.status(401).json({ error: "Incorrect email or password." });
    await loginSession(req, user.id);
    res.json({ user: { id: user.id, email: user.email, firstName: user.first_name, lastName: user.last_name } });
  } catch (err) {
    console.error("Error in /api/login:", err.message);
    res.status(500).json({ error: "Could not log you in. Please try again." });
  }
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ ok: true });
  });
});

app.get("/api/me", async (req, res) => {
  if (!req.session.userId) return res.json({ user: null });
  try {
    const result = await pool.query(
      "SELECT id, email, first_name, last_name FROM users WHERE id = $1",
      [req.session.userId]
    );
    const u = result.rows[0];
    if (!u) return res.json({ user: null });
    res.json({ user: { id: u.id, email: u.email, firstName: u.first_name, lastName: u.last_name } });
  } catch (err) {
    console.error("Error in /api/me:", err.message);
    res.json({ user: null });
  }
});

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Resolved at startup
let assistantId = null;

async function resolveAssistant() {
  // Look for an existing assistant with the same name to avoid duplicates
  let page = await openai.beta.assistants.list({ limit: 100, order: "desc" });
  for (const a of page.data) {
    if (a.name === config.assistant_name) {
      console.log(`Using existing assistant: ${a.id} (${a.name})`);
      return a.id;
    }
  }

  // Create a new one
  const assistant = await openai.beta.assistants.create({
    name: config.assistant_name,
    instructions: config.assistant_instructions,
    model: config.model,
    tools: [{ type: "file_search" }],
    tool_resources: {
      file_search: {
        vector_store_ids: [config.vector_store_id],
      },
    },
  });
  console.log(`Created new assistant: ${assistant.id} (${assistant.name})`);
  return assistant.id;
}

// Create a new thread
app.post("/api/thread", async (req, res) => {
  try {
    const thread = await openai.beta.threads.create();
    res.json({ threadId: thread.id });
  } catch (err) {
    console.error("Error creating thread:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Send a message and get assistant reply
const LEVEL_INSTRUCTIONS = {
  simple:
    "Explain at a SIMPLE level: assume no background knowledge. Use everyday analogies, avoid jargon and equations, keep it short and friendly.",
  intermediate:
    "Explain at an INTERMEDIATE level: assume undergraduate-level familiarity. Introduce key terminology and simple math where helpful.",
  advanced:
    "Explain at an ADVANCED level: assume strong technical background. Use precise terminology, derivations, and equations freely.",
  expert:
    "Explain at an EXPERT level: assume the reader is a researcher in this field. Be rigorous, discuss subtleties, limitations, and open questions; do not simplify.",
};

app.post("/api/chat", async (req, res) => {
  const { threadId, message, level } = req.body;
  if (!threadId || !message) {
    return res.status(400).json({ error: "threadId and message are required" });
  }
  if (!assistantId) {
    return res.status(503).json({ error: "Assistant not ready yet, please retry." });
  }

  try {
    // Add user message
    await openai.beta.threads.messages.create(threadId, {
      role: "user",
      content: message,
    });

    // Start a run
    const runOpts = { assistant_id: assistantId };
    const levelInstruction = LEVEL_INSTRUCTIONS[(level || "").toLowerCase()];
    if (levelInstruction) runOpts.additional_instructions = levelInstruction;
    const run = await openai.beta.threads.runs.create(threadId, runOpts);

    // Poll until complete
    let runStatus = run;
    while (
      runStatus.status === "queued" ||
      runStatus.status === "in_progress"
    ) {
      await new Promise((r) => setTimeout(r, 1000));
      runStatus = await openai.beta.threads.runs.retrieve(threadId, run.id);
    }

    if (runStatus.status !== "completed") {
      return res.status(500).json({
        error: `Run ended with status: ${runStatus.status}`,
      });
    }

    // Get the latest assistant message
    const messages = await openai.beta.threads.messages.list(threadId, {
      limit: 1,
      order: "desc",
    });

    const assistantMsg = messages.data[0];
    if (!assistantMsg || assistantMsg.role !== "assistant") {
      return res.status(500).json({ error: "No assistant response found" });
    }

    const parts = assistantMsg.content.filter((c) => c.type === "text");
    const text = parts.map((p) => p.text.value).join("\n");

    res.json({ reply: text });
  } catch (err) {
    console.error("Error in /api/chat:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Generate a short chat title from the first messages
app.post("/api/title", async (req, res) => {
  const { userMessage, assistantReply } = req.body;
  if (!userMessage) {
    return res.status(400).json({ error: "userMessage is required" });
  }
  try {
    const completion = await openai.chat.completions.create({
      model: config.model,
      max_tokens: 16,
      messages: [
        {
          role: "system",
          content:
            "Generate a very short title (2-4 words, no quotes, no punctuation) for a chat that starts with the following exchange. Reply with the title only.",
        },
        {
          role: "user",
          content: `User: ${userMessage}\nAssistant: ${(assistantReply || "").slice(0, 500)}`,
        },
      ],
    });
    const title = (completion.choices[0]?.message?.content || "").trim().replace(/^["']|["']$/g, "");
    res.json({ title: title || "New chat" });
  } catch (err) {
    console.error("Error in /api/title:", err.message);
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, "0.0.0.0", async () => {
  console.log(`Paper Reader server running on port ${PORT}`);
  try {
    await ensureSchema();
  } catch (err) {
    console.error("Failed to ensure database schema:", err.message);
  }
  try {
    assistantId = await resolveAssistant();
    console.log("Assistant ready.");
  } catch (err) {
    console.error("Failed to resolve assistant:", err.message);
  }
});
