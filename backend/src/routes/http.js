/*
 * HTTP helpers for the API routes: JSON responses, reading a JSON body, and errors with a status.
 */
const MAX_BODY = 1024 * 1024;

export const fail = (status, message, code = "bad_request", field) => Object.assign(new Error(message), { status, code, ...(field ? { field } : {}) });

export function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function readJson(req) {
  if (!/^application\/json/.test(req.headers["content-type"] || "")) throw fail(415, "Send JSON.");
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw fail(413, "That’s too large to save.");
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
  } catch {
    throw fail(400, "Invalid JSON.");
  }
}
