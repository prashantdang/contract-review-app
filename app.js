(function () {
  "use strict";

  // Two n8n webhooks. Their addresses live in config.js, which is kept out of Git
  // (see config.example.js).
  //
  // Ingestion: called once per upload with multipart/form-data field
  //   data – the uploaded PDF (binary)
  // It indexes the contract into a single shared vector store, replacing whatever
  // was there, so only one contract is loaded at a time.
  //
  // Chat: called once per message with multipart/form-data field
  //   message – the user's question
  // and returns { "response": string, "citation": string[], "reasoning": string }.
  const config = window.APP_CONFIG || {};
  const INGEST_WEBHOOK_URL = config.INGEST_WEBHOOK_URL || "";
  const CHAT_WEBHOOK_URL = config.CHAT_WEBHOOK_URL || "";
  const REQUEST_TIMEOUT_MS = 120000;
  const INGEST_TIMEOUT_MS = 300000; // indexing a long contract can take a while

  // ---------- Contract upload & preview ----------
  const dropZone = document.getElementById("dropZone");
  const fileInput = document.getElementById("fileInput");
  const viewer = document.getElementById("viewer");
  const pdfFrame = document.getElementById("pdfFrame");
  const fileName = document.getElementById("fileName");
  const fileDetail = document.getElementById("fileDetail");
  const replaceBtn = document.getElementById("replaceBtn");
  const topUploadBtn = document.getElementById("topUploadBtn");
  const uploadError = document.getElementById("uploadError");

  let currentUrl = null;
  // "none" (no contract) | "indexing" | "ready" | "failed"
  let ingestState = "none";
  // Bumped on every upload so a slow, older ingestion can't overwrite a newer one.
  let uploadId = 0;

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function isPdf(file) {
    return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  }

  function showError(message) {
    uploadError.textContent = message;
    dropZone.hidden = false;
    viewer.hidden = true;
  }

  function showFile(file) {
    if (!file) return;
    if (!isPdf(file)) {
      showError("That file isn't a PDF. Please upload a .pdf contract.");
      return;
    }
    uploadError.textContent = "";

    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = URL.createObjectURL(file);

    // The browser's built-in PDF viewer renders the file and scrolls on its own.
    pdfFrame.src = currentUrl + "#navpanes=0&view=FitH";
    fileName.textContent = file.name;
    fileName.title = file.name;

    dropZone.hidden = true;
    viewer.hidden = false;
    replaceBtn.hidden = false;

    ingestFile(file);
  }

  function setFileStatus(text, kind) {
    fileDetail.textContent = text;
    fileDetail.classList.toggle("is-pending", kind === "pending");
    fileDetail.classList.toggle("is-error", kind === "error");
  }

  // Send the PDF to the ingestion webhook. Chat stays disabled until this succeeds.
  async function ingestFile(file) {
    const id = ++uploadId;
    const size = formatSize(file.size);

    ingestState = "indexing";
    setFileStatus(size + " · Indexing contract…", "pending");
    updateSendState();

    try {
      if (!INGEST_WEBHOOK_URL) {
        throw new Error(
          "Indexing isn't set up yet. Copy config.example.js to config.js and add your webhook addresses."
        );
      }
      const form = new FormData();
      form.append("data", file, file.name);
      await postToWebhook(INGEST_WEBHOOK_URL, form, INGEST_TIMEOUT_MS, "indexing service");
      if (id !== uploadId) return; // a newer upload has taken over
      ingestState = "ready";
      setFileStatus(size + " · Ready for questions", "ready");
    } catch (err) {
      if (id !== uploadId) return;
      ingestState = "failed";
      setFileStatus("Couldn't index this contract. " + err.message + " Upload it again to retry.", "error");
    }
    updateSendState();
  }

  function openPicker() { fileInput.click(); }

  dropZone.addEventListener("click", openPicker);
  dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openPicker();
    }
  });
  replaceBtn.addEventListener("click", openPicker);
  topUploadBtn.addEventListener("click", openPicker);

  fileInput.addEventListener("change", () => {
    showFile(fileInput.files[0]);
    fileInput.value = ""; // allow re-selecting the same file
  });

  ["dragenter", "dragover"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.add("dragover");
    })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropZone.classList.remove("dragover");
    })
  );
  dropZone.addEventListener("drop", (e) => showFile(e.dataTransfer.files[0]));

  // Stop the browser from navigating away when a file is dropped outside the drop zone.
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());

  // ---------- Chat ----------
  const messages = document.getElementById("messages");
  const chatForm = document.getElementById("chatForm");
  const chatInput = document.getElementById("chatInput");
  const sendBtn = document.getElementById("sendBtn");
  const hint = document.getElementById("hint");
  const chips = document.querySelectorAll(".chip");

  let waiting = false;

  function scrollToBottom() {
    messages.scrollTop = messages.scrollHeight;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text; // always text, never HTML from the server
    return node;
  }

  function addRow(role) {
    const row = el("div", "msg " + (role === "user" ? "msg-user" : "msg-ai"));
    if (role !== "user") {
      const avatar = el("span", "avatar", "AI");
      avatar.setAttribute("aria-hidden", "true");
      row.appendChild(avatar);
    }
    const bubble = el("div", "bubble");
    row.appendChild(bubble);
    messages.appendChild(row);
    scrollToBottom();
    return bubble;
  }

  function addUserMessage(text) {
    addRow("user").textContent = text;
  }

  function addTypingIndicator() {
    const bubble = addRow("ai");
    bubble.innerHTML =
      '<span class="typing" aria-label="Assistant is typing"><span></span><span></span><span></span></span>';
    return bubble;
  }

  // ---------- Sources and reasoning (presentation only; parsing is unchanged) ----------
  const CHEVRON_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  let sourceCount = 0; // unique ids for aria-controls

  // Read a page number only if the citation text states one ("Page 4", "p. 4", "pg 4").
  function pageFromCitation(text) {
    const m = text.match(/\b(?:pages?|pg\.?|p\.)\s*(\d{1,4})\b/i);
    return m ? Number(m[1]) : null;
  }

  // Use the text before the first ": " or " — " as a short row title,
  // e.g. "Interest schedule and accrual: Section 2.2.1 …" → "Interest schedule and accrual".
  // Without a separator the whole citation is the title (CSS truncates it).
  function titleFromCitation(text) {
    const m = text.match(/^(.{3,140}?)(?::\s|\s[—–]\s)/);
    const title = m ? m[1] : text;
    return title.replace(/\s*\((?:pages?|pg\.?|p\.)\s*\d{1,4}\)/i, "").trim() || text;
  }

  // Move the PDF viewer to a page through the viewer's own #page= parameter.
  // Changing only the #fragment doesn't make the built-in viewer jump, so the
  // frame is blanked first and then reopened at that page.
  // Only offered while the contract the answer came from is still loaded.
  function goToPage(page) {
    const target = currentUrl + "#page=" + page + "&navpanes=0&view=FitH";
    pdfFrame.src = "about:blank";
    requestAnimationFrame(() => { pdfFrame.src = target; });
  }

  function chevron() {
    const span = el("span", "source-chevron");
    span.setAttribute("aria-hidden", "true");
    span.innerHTML = CHEVRON_SVG; // static markup, no server text
    return span;
  }

  function renderSource(text, index, expanded, answerUploadId) {
    const item = el("li", "source");
    const page = pageFromCitation(text);
    const bodyId = "source-body-" + ++sourceCount;

    const toggle = el("button", "source-row");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setAttribute("aria-controls", bodyId);
    toggle.title = text;
    toggle.appendChild(el("span", "source-index", String(index + 1)));
    toggle.appendChild(el("span", "source-title", titleFromCitation(text)));
    if (page) toggle.appendChild(el("span", "page-badge", "p. " + page));
    toggle.appendChild(chevron());

    const body = el("div", "source-body");
    body.id = bodyId;
    body.hidden = !expanded;
    body.appendChild(el("p", "source-excerpt", text));

    if (page) {
      const go = el("button", "btn btn-secondary btn-sm", "Go to page " + page);
      go.type = "button";
      go.addEventListener("click", () => {
        if (answerUploadId !== uploadId) {
          go.disabled = true;
          go.textContent = "Contract was replaced";
          return;
        }
        goToPage(page);
      });
      body.appendChild(go);
    }

    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      body.hidden = !open;
    });

    item.appendChild(toggle);
    item.appendChild(body);
    return item;
  }

  // Fill an assistant bubble with the webhook's answer, sources and reasoning.
  function renderAnswer(bubble, answer) {
    bubble.textContent = "";
    bubble.classList.add("bubble-answer");
    bubble.appendChild(el("p", "answer", answer.response));

    if (answer.citation.length) {
      const block = el("div", "sources");
      block.appendChild(el("p", "meta-label", "Sources (" + answer.citation.length + ")"));
      const list = el("ol", "source-list");
      // The first source starts open; the rest stay compact until clicked.
      answer.citation.forEach((c, i) => list.appendChild(renderSource(c, i, i === 0, uploadId)));
      block.appendChild(list);
      bubble.appendChild(block);
    }

    if (answer.reasoning) {
      const details = el("details", "reasoning");
      const summary = el("summary", "reasoning-toggle", "Model reasoning");
      summary.appendChild(chevron());
      details.appendChild(summary);
      details.appendChild(el("p", "reasoning-text", answer.reasoning));
      bubble.appendChild(details);
    }
  }

  function renderError(bubble, message) {
    bubble.textContent = "";
    bubble.classList.add("bubble-error");
    bubble.appendChild(el("p", "answer", message));
  }

  // Check the webhook JSON and give back { response, citation[], reasoning }.
  function normalizeAnswer(data) {
    // n8n sometimes wraps the item in an array.
    if (Array.isArray(data)) data = data[0];
    if (!data || typeof data !== "object" || typeof data.response !== "string") {
      throw new Error("The webhook replied, but not in the expected format.");
    }
    const citation = Array.isArray(data.citation)
      ? data.citation.filter((c) => typeof c === "string" && c.trim() !== "")
      : [];
    const reasoning = typeof data.reasoning === "string" ? data.reasoning.trim() : "";
    return { response: data.response.trim(), citation, reasoning };
  }

  // POST form data to a webhook and return the response, turning network,
  // timeout and HTTP failures into readable messages. `name` is how the
  // service is described in those messages.
  async function postToWebhook(url, form, timeoutMs, name) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res;
    try {
      res = await fetch(url, { method: "POST", body: form, signal: controller.signal });
    } catch (err) {
      if (err.name === "AbortError") {
        throw new Error("The request took too long and was cancelled. Please try again.");
      }
      throw new Error("Couldn't reach the " + name + ". Check your connection and try again.");
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      if (res.status === 404 && url.includes("/webhook-test/")) {
        throw new Error(
          "The " + name + " isn't listening right now (404). In n8n, click “Listen for test event” on the workflow, or switch to the production webhook URL."
        );
      }
      throw new Error("The " + name + " returned an error (" + res.status + "). Please try again.");
    }
    return res;
  }

  async function askWebhook(message) {
    if (!CHAT_WEBHOOK_URL) {
      throw new Error(
        "The assistant isn't set up yet. Copy config.example.js to config.js and add your webhook addresses."
      );
    }

    const form = new FormData();
    form.append("message", message);

    const res = await postToWebhook(CHAT_WEBHOOK_URL, form, REQUEST_TIMEOUT_MS, "contract assistant");

    let data;
    try {
      data = await res.json();
    } catch (err) {
      throw new Error("The webhook replied, but its response wasn't valid JSON.");
    }
    return normalizeAnswer(data);
  }

  const HINTS = {
    none: "Upload a contract to start asking questions",
    indexing: "Indexing contract… you can ask questions once it's ready",
    failed: "Indexing failed. Upload the contract again to retry",
    ready: "Enter to send · Shift + Enter for a new line",
  };

  function updateSendState() {
    const ready = ingestState === "ready";
    const hasText = chatInput.value.trim() !== "";
    chatInput.disabled = !ready;
    sendBtn.disabled = waiting || !ready || !hasText;
    chips.forEach((chip) => (chip.disabled = waiting || !ready));
    hint.textContent = HINTS[ingestState];
  }

  function autoResize() {
    chatInput.style.height = "auto";
    chatInput.style.height = chatInput.scrollHeight + "px";
  }

  async function send(text) {
    text = text.trim();
    if (!text || waiting) return;
    if (ingestState !== "ready") {
      updateSendState();
      return;
    }

    addUserMessage(text);
    chatInput.value = "";
    autoResize();

    waiting = true;
    updateSendState();
    const bubble = addTypingIndicator();

    try {
      const answer = await askWebhook(text);
      renderAnswer(bubble, answer);
    } catch (err) {
      renderError(bubble, err.message);
    } finally {
      waiting = false;
      updateSendState();
      scrollToBottom();
      chatInput.focus();
    }
  }

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    send(chatInput.value);
  });

  // Enter sends, Shift+Enter adds a new line.
  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(chatInput.value);
    }
  });

  chatInput.addEventListener("input", () => {
    autoResize();
    updateSendState();
  });

  chips.forEach((chip) => chip.addEventListener("click", () => send(chip.textContent)));

  updateSendState();
})();
