// Only the server holds the JamSounds purpose key. The relay scopes the signed
// body to this app; a different app's key cannot resolve or send to its list.
"use strict";
const { createHmac, randomUUID } = require("node:crypto");

const APP = "jamsounds";
const URL = "https://post.cannoncodeconnect.com/api/auth/text-relay";

async function relay(action, fields = {}) {
  const key = Buffer.from(process.env.JAMSOUNDS_TEXT_KEY || "", "base64");
  if (key.length !== 32) throw new Error("Text sign-in unavailable");
  const raw = JSON.stringify({ app: APP, action, ...fields });
  const id = randomUUID();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const mac = createHmac("sha256", key).update(`${id}.${timestamp}.${raw}`).digest("base64");
  const response = await fetch(URL, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${mac}`,
    },
    body: raw,
  });
  if (!response.ok) throw new Error("Text sign-in unavailable");
  return response.json();
}

module.exports = { relay };
