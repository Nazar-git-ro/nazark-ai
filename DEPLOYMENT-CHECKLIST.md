# Deployment checklist

- [ ] Ollama responds at `127.0.0.1:11434`.
- [ ] `qwen2.5:1.5b` is installed.
- [ ] `.env` exists locally and is not committed.
- [ ] Admin account created with `npm run create-admin`.
- [ ] API starts with `npm start`.
- [ ] `GET /api/health` reports `ollama: true`.
- [ ] GitHub Pages origin is configured exactly in `.env`.
- [ ] `public/config.js` points to the HTTPS API hostname.
- [ ] Cloudflare Tunnel routes only to `127.0.0.1:8787`.
- [ ] Ollama port 11434 is not publicly exposed.
- [ ] Invite code can be created and used only once.
- [ ] Non-admin users cannot open admin endpoints.
- [ ] User A cannot read User B's chats.
- [ ] Database and app-secret backups are configured.
