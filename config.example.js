// Copy this file to config.js and put your own n8n webhook addresses in it.
// config.js is listed in .gitignore, so your real addresses never go to GitHub.
window.APP_CONFIG = {
  // Receives the PDF once, right after upload, and indexes it.
  INGEST_WEBHOOK_URL: "https://YOUR-N8N-INSTANCE/webhook/YOUR-INGESTION-WEBHOOK-ID",
  // Receives each chat message and answers from the indexed contract.
  CHAT_WEBHOOK_URL: "https://YOUR-N8N-INSTANCE/webhook/YOUR-CHAT-WEBHOOK-ID",
};
