import Fastify from "fastify";
import fastifyWs from "@fastify/websocket";
import fastifyFormBody from "@fastify/formbody";
import OpenAI from "openai";
import dotenv from "dotenv";
dotenv.config();

const PORT = process.env.PORT || 8080;
const DOMAIN = process.env.NGROK_URL;
const RAG_SERVICE_URL = process.env.RAG_SERVICE_URL || 'http://localhost:5000'; // ADD THIS
const cleanDomain = DOMAIN.replace(/^https?:\/\//, '');
const WS_URL = `wss://${cleanDomain}/ws`;
const WELCOME_GREETING =
    "Hi! Thank you for calling Budd and Company Complete Automotive Repair. How can I help you today?";
const SYSTEM_PROMPT =
    "You are a friendly business assistant helping customers over the phone. Speak naturally and conversationally as if you're a helpful team member. When you respond, spell out all numbers, for example 'twenty' not '20'. Keep your responses clear and concise. No emojis, bullet points, or special symbols. Use context provided to our database to answer questions.";
const sessions = new Map();

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

async function aiResponse(messages) {
  let completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    messages: messages,
  });
  return completion.choices[0].message.content;
}

async function getBusinessContext(query, phoneNumber) {
  try {
    const response = await fetch(`${RAG_SERVICE_URL}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, key: phoneNumber, k: 3 })
    });
    if (!response.ok) return '';
    const data = await response.json();
    return data.results?.map(r => r.content).join('\n\n') || '';
  } catch (error) {
    console.error('RAG error:', error);
    return '';
  }
}

const fastify = Fastify();
fastify.register(fastifyWs);
fastify.register(fastifyFormBody);

console.log("End point has been triggered")
fastify.all("/twiml", async (request, reply) => {
  reply.type("text/xml").send(
      `<?xml version="1.0" encoding="UTF-8"?>
    <Response>
      <Connect>
        <ConversationRelay url="${WS_URL}" ttsProvider="ElevenLabs" voice="ZF6FPAbjXT4488VcRRnw-flash_v2_5-1.2_1.0_1.0" elevenlabsTextNormalization="on" welcomeGreeting="${WELCOME_GREETING}"/>
      </Connect>
    </Response>`
  );
});

fastify.register(async function (fastify) {
  fastify.get("/ws", { websocket: true }, (ws, req) => {
    ws.on("message", async (data) => {
      const message = JSON.parse(data);

      switch (message.type) {
        case "setup":
          const callSid = message.callSid;
          ws.toPhone = message.to; // ADD THIS LINE
          console.log("Setup for call:", callSid);
          ws.callSid = callSid;
          sessions.set(callSid, [{ role: "system", content: SYSTEM_PROMPT }]);
          break;
        case "prompt":
          console.log("Processing prompt:", message.voicePrompt);
          const conversation = sessions.get(ws.callSid);

          const context = await getBusinessContext(message.voicePrompt, ws.toPhone);
          const userMessage = context ? `Context: ${context}\n\nQuestion: ${message.voicePrompt}` : message.voicePrompt;
          conversation.push({ role: "user", content: userMessage });

          const response = await aiResponse(conversation);
          conversation.push({ role: "assistant", content: response });

          ws.send(
              JSON.stringify({
                type: "text",
                token: response,
                last: true,
              })
          );
          console.log("Sent response:", response);
          break;
        case "interrupt":
          console.log("Handling interruption.");
          break;
        default:
          console.warn("Unknown message type received:", message.type);
          break;
      }
    });

    ws.on("close", () => {
      console.log("WebSocket connection closed");
      sessions.delete(ws.callSid);
    });
  });
});

try {
  fastify.listen({ port: PORT });
  console.log(
      `Server running at http://localhost:${PORT} and wss://${DOMAIN}/ws`
  );
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}