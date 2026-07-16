# Helpful Paper Reader

A browser-based chat app that lets you ask questions about research papers stored in an OpenAI vector store. Powered by the OpenAI Assistants API.

## Stack

- **Backend:** Node.js + Express (`server.js`)
- **Frontend:** Vanilla HTML/CSS/JS (`public/index.html`)
- **AI:** OpenAI Assistants API (file_search tool + vector store)

## Configuration

Edit `config.json` to change:
- `assistant_instructions` — system prompt for the assistant
- `model` — OpenAI model (default: `gpt-4o-mini`)
- `vector_store_id` — the OpenAI vector store containing your papers

## Running

```bash
npm install
npm start
```

The server listens on port 5000.

## Secrets required

| Secret | Description |
|--------|-------------|
| `OPENAI_API_KEY` | Your OpenAI API key |

## User preferences

- Keep the existing project structure (config.json + server.js + public/)
