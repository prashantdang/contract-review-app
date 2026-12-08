# Contract Review App

A simple web app for asking questions about a PDF contract. Upload a contract, read it on the left, and ask questions in the chat on the right. Answers come from an n8n workflow and show the exact clauses they are based on.

Built with plain HTML, CSS and JavaScript. There are no frameworks, packages or build steps.

## Key features

- **Contract preview:** drag and drop a PDF, or browse for one. It opens in the left panel using your browser's PDF viewer and is indexed once, right after upload.
- **Side-by-side layout:** the contract and the chat each scroll on their own, so you can read while you ask.
- **Answers with sources:** each reply shows the answer, the contract clauses it relies on (with section or page), and a short reason linking the two.
- **Honest "not found" replies:** if the contract doesn't cover a question, the app says so instead of guessing.
- **Quick questions:** one-click buttons for common questions like "Summarize key terms" and "Flag risks".
- **Clear error messages:** for when the webhook can't be reached, takes too long, or replies in an unexpected format.

## How it works

The app talks to two n8n webhooks, both sent as `multipart/form-data`:

| Webhook   | When                        | Field     | Contents            |
|-----------|-----------------------------|-----------|---------------------|
| Ingestion | Once, right after upload    | `data`    | The uploaded PDF    |
| Chat      | Every time you send a question | `message` | The user's question |

While the contract is being indexed, the app shows "Indexing contract…" and keeps the chat disabled. If indexing fails, it shows the error and you can upload the file again. The ingestion workflow replaces whatever was indexed before, so one contract is loaded at a time.

The chat webhook must reply with JSON in this shape:

```json
{
  "response": "The answer, based only on the contract",
  "citation": ["Section 3.2 (Page 2): the exact clause text"],
  "reasoning": "1-2 sentences on how the citations support the answer"
}
```

If the contract doesn't contain the answer, `response` is `"This information is not mentioned in the contract."`, `citation` is `[]` and `reasoning` is `""`.

## Run it locally

1. **Download the code.**

   ```bash
   git clone https://github.com/prashantdang/contract-review-app.git
   ```

   ```bash
   cd contract-review-app
   ```

2. **Add your webhook address.** Copy the example settings file:

   ```bash
   cp config.example.js config.js
   ```

   Then open `config.js` and replace the two placeholders with your n8n ingestion and chat webhook URLs. `config.js` is listed in `.gitignore`, so your addresses are never committed.

3. **Open the app.** Double-click `index.html`, or run:

   ```bash
   open index.html
   ```

   No server or install is needed.

### n8n setup notes

- The ingestion workflow should reply only once indexing is finished (any 2xx response counts as success), so the chat isn't enabled too early.
- The chat workflow must end with a **Respond to Webhook** node that returns the JSON above.
- A **test URL** (`/webhook-test/`) only answers while "Listen for test event" is active in n8n. For everyday use, activate the workflow and use the **production URL** (`/webhook/`).
- If the browser blocks the request, set **Allowed Origins (CORS)** on the Webhook node to `*`.
- The webhook address is visible to anyone who can open the app in a browser. Turn on authentication on the Webhook node before sharing it widely.

## Project files

| File                | Purpose                                         |
|---------------------|-------------------------------------------------|
| `index.html`        | Page layout                                     |
| `styles.css`        | Styling (navy and orange theme)                 |
| `app.js`            | Upload, preview, chat and webhook logic         |
| `config.example.js` | Template for your private `config.js` (both webhook URLs) |
