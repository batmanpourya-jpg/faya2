const SYSTEM_PROMPT = `You are FAYA, a helpful, friendly AI assistant.
Reply in the same language as the user's latest message (Persian or English).
Be accurate, clear, and kind. If you are unsure, say so.`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/speech") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION) {
        return json({ error: "Azure Speech is not configured. Set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION Worker secrets." }, 503);
      }
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Invalid JSON body." }, 400); }
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return json({ error: "Text is required." }, 400);
      if (text.length > 5000) return json({ error: "Text is too long for one speech request." }, 413);

      try {
        const region = String(env.AZURE_SPEECH_REGION).trim();
        const tokenResponse = await fetch(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
          method: "POST",
          headers: { "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY, "Content-Length": "0" }
        });
        if (!tokenResponse.ok) throw new Error(`Azure token request failed (${tokenResponse.status})`);
        const token = await tokenResponse.text();
        const safeText = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const ssml = `<speak version="1.0" xml:lang="fa-IR"><voice name="fa-IR-FaridNeural">${safeText}</voice></speak>`;
        const speechResponse = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
            "User-Agent": "FAYA"
          },
          body: ssml
        });
        if (!speechResponse.ok) throw new Error(`Azure speech request failed (${speechResponse.status})`);
        return new Response(speechResponse.body, {
          headers: {
            "Content-Type": "audio/mpeg",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
          }
        });
      } catch (error) {
        console.error("Azure Speech failed:", error?.message || error);
        return json({ error: "Azure Speech could not synthesize this text. Check the Speech resource key, region, and quota." }, 502);
      }
    }

    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (!env.AI) return json({ error: "Workers AI binding (AI) is not configured." }, 503);

      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Invalid JSON body." }, 400); }

      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        return json({ error: "messages must be a non-empty array." }, 400);
      }

      const messages = body.messages.slice(-20)
        .filter(m => m && ["user", "assistant"].includes(m.role) &&
          typeof m.content === "string" && m.content.trim())
        .map(m => ({ role: m.role, content: m.content.slice(0, 6000) }));

      if (!messages.length || messages[messages.length - 1].role !== "user") {
        return json({ error: "A user message is required." }, 400);
      }

      try {
        const result = await env.AI.run(
          env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          { messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages], max_tokens: 1200 }
        );
        const reply = result?.response || result?.output_text || result?.choices?.[0]?.message?.content;
        if (!reply) return json({ error: "The AI returned an empty response." }, 502);
        return json({ reply: String(reply) });
      } catch (error) {
        console.error("Workers AI chat failed:", error?.message || error);
        return json({ error: "Cloudflare AI chat failed. Check the AI binding, model availability, and account limits." }, 502);
      }
    }

    return env.ASSETS.fetch(request);
  }
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}
