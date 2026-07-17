import express from "express";
import { readFileSync } from "fs";
import OpenAI from "openai";

const config = JSON.parse(readFileSync("./config.json", "utf8"));
const app = express();
app.use(express.json());
app.use(express.static("public"));

app.get("/chat", (req, res) => {
  res.sendFile("chat.html", { root: "public" });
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
app.post("/api/chat", async (req, res) => {
  const { threadId, message } = req.body;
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
    const run = await openai.beta.threads.runs.create(threadId, {
      assistant_id: assistantId,
    });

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
    assistantId = await resolveAssistant();
    console.log("Assistant ready.");
  } catch (err) {
    console.error("Failed to resolve assistant:", err.message);
  }
});
