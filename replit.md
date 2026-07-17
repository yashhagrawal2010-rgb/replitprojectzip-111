# Conceptor AI

A browser-based chat app ("Conceptor AI") that lets you ask questions about research papers stored in an OpenAI vector store. Powered by the OpenAI Assistants API.

## Stack

- **Backend:** Node.js + Express (`server.js`)
- **Frontend:** Vanilla HTML/CSS/JS in `public/` — `index.html` (landing page), `chat.html` (chat app), `signup.html`, `login.html`
- **AI:** OpenAI Assistants API (file_search tool + vector store); KaTeX for math rendering
- **Database:** Replit PostgreSQL (`users` table + session store)
- **Auth:** Email/password accounts (bcryptjs) with express-session + connect-pg-simple; routes `/api/signup`, `/api/login`, `/api/logout`, `/api/me`. No email verification.

## Features

- Multi-chat sidebar (localStorage persistence), AI auto-naming of chats, pin/rename/delete
- Difficulty selector (Simple/Intermediate/Advanced/Expert) — sent as `level` to `/api/chat`, mapped to `additional_instructions` on the assistant run; shown as a badge in the header
- Points/levels gamification, dark mode, LaTeX rendering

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
