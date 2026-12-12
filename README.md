# Nazark AI

A private-invitation AI chat. The frontend is static and can be published on GitHub Pages. The Node.js API, SQLite database, and Ollama stay on your Mac.

## Requirements

- macOS
- Node.js 22.13+ (Node 26 is fine)
- Ollama installed and running
- A model pulled into Ollama, e.g. `ollama pull qwen2.5:1.5b`

This project uses Node's built-in `node:sqlite`; no `npm install` is required.

## 1. Start Ollama

Open Ollama and make sure this works:

```bash
ollama list
curl http://127.0.0.1:11434/api/tags
```

If the model is missing:

```bash
ollama pull qwen2.5:1.5b
```

## 2. First local launch (no manual configuration)

The project is preconfigured for local testing: frontend `http://127.0.0.1:5500`, API `http://127.0.0.1:8787`, and Ollama `http://127.0.0.1:11434`. You do not need to create or edit `.env` for this first launch. The server creates a private local application secret automatically.

Create the administrator once:

```bash
npm run create-admin
```

Enter your email, account name (3–32 letters/numbers/underscore/hyphen), and password (minimum 4 characters). Four-character passwords are supported as requested, but are weak; use a longer unique password, especially before making the service public. The first admin is the owner.

## 3. Run locally

Terminal window 1 (API):

```bash
npm start
```

Terminal window 2 (frontend):

```bash
python3 -m http.server 5500 --bind 127.0.0.1 --directory public
```

Open `http://127.0.0.1:5500`. Keep both Terminal windows open.

## 4. Local checks

```bash
curl http://127.0.0.1:8787/api/health
curl http://127.0.0.1:8787/api/models
```

## 5. Publish the frontend on GitHub Pages

1. Create a GitHub repository, e.g. `nazark-ai`.
2. Upload the **contents of `public/`** to the repository root (or use a `gh-pages` branch).
3. In repository Settings → Pages, publish from the selected branch and folder.
4. Copy the site origin. For example, `https://YOURNAME.github.io`.
5. In `public/config.js`, set `API_BASE` to your public HTTPS API hostname, e.g. `https://ai-api.example.com`.
6. In the backend `.env`, set `PUBLIC_ORIGIN` to the exact GitHub Pages origin, e.g. `https://YOURNAME.github.io`.
7. Commit and push the updated `config.js`.

GitHub Pages is static hosting. It does not run Node.js or SQLite. Never upload `.env`, `data/`, database files, tokens, or the backend secrets to GitHub.

## 6. Publish the Mac API safely

Use a persistent HTTPS hostname and Cloudflare Tunnel (recommended) to route that hostname to `http://127.0.0.1:8787`. Keep the Node server bound to `127.0.0.1`; do not expose Ollama port 11434 directly. Configure Cloudflare DNS/Tunnel using its official dashboard and install `cloudflared` on the Mac. Once the API hostname is working over HTTPS:

- set `public/config.js` `API_BASE` to that HTTPS hostname;
- set `.env` `PUBLIC_ORIGIN` to the GitHub Pages origin;
- set `.env` `COOKIE_SECURE=1` (the app uses bearer auth; this flag is reserved for future cookie use);
- restart the Node server and redeploy `public/` to GitHub Pages.

A temporary `trycloudflare.com` URL changes and is not suitable as a permanent service address. For a stable public service, use a domain you control and Cloudflare Tunnel. Do not publish the API URL until you have tested authentication and invite registration.

## 7. Invite users

Sign in using your admin account. Click the profile/avatar to open the admin panel, then **Створити код**. Give the one-time code privately to one person. The code expires after 7 days and can be used once. The invited person chooses their own username, email, and password on the registration tab.

## Included features

- Invitation-only account registration (one-time codes, 7-day expiry)
- Admin account created locally through CLI
- Password hashing with scrypt and per-user salts
- Random bearer session tokens, stored hashed in SQLite
- Per-user private chat history
- Ollama model discovery and chat completions
- Admin user list and account disable/enable
- Basic API rate limits, input limits, ownership checks, CORS allowlist
- Responsive dark chat UI

## Important operational notes

- Your Mac must stay powered on, awake, connected to the internet, and running Ollama, Node.js, and the tunnel for the public service to work.
- A single Qwen 1.5B model may be slow or weak with multiple users. The API currently handles each chat request synchronously; add a proper global generation queue and per-user quotas before inviting many people.
- Back up `data/nazark.sqlite` and `data/.app-secret`. If the secret file is lost, existing sessions become unusable; if the database is lost, accounts and chat history are lost.
- The first version is a functional foundation, not a hardened commercial service. Before broad public use, add HTTPS-only security headers, CSRF strategy if cookie auth is introduced, persistent rate limiting, audit logs, backups, and a generation queue.


### Реєстрація за кодом

На першому кроці людина вводить лише код запрошення. Після перевірки коду відкривається другий крок із полями імені акаунта, електронної пошти та пароля. Код повторно перевіряється сервером під час створення акаунта й позначається використаним лише після успішного створення.
