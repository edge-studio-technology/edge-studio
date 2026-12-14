import { env } from "../../config/env.js";
import { fetchJsonWithTimeout } from "../../shared/http.js";
import { redactError, redactSecrets, redactStrings } from "../../shared/redact.js";

export type MinimaRpcResult = {
  ok: boolean;
  status: number;
  command: string;
  body: unknown;
};

// Minima checks its rpcpassword as HTTP Basic auth for the fixed user "minima".
function minimaRpcRequestOptions(): RequestInit {
  if (!env.minimaRpcPassword) return {};
  const credentials = Buffer.from(`minima:${env.minimaRpcPassword}`).toString("base64");
  return { headers: { Authorization: `Basic ${credentials}` } };
}

export async function fetchMinimaStatus(timeoutMs = 5000): Promise<MinimaRpcResult> {
  const { response, body } = await fetchJsonWithTimeout(env.minimaStatusUrl, minimaRpcRequestOptions(), timeoutMs);
  return {
    ok: response.ok,
    status: response.status,
    command: "status",
    body
  };
}

// command can carry a password (`backup ... password:"..."`) — redact before returning.
// body uses redactStrings, not redactDeep: its keys (`tokenid`, `token`) are Minima's data.
export async function runMinimaPathCommand(command: string, timeoutMs = 5000): Promise<MinimaRpcResult> {
  const url = new URL(env.minimaStatusUrl);
  url.pathname = `/${encodeURIComponent(command)}`;
  url.search = "";

  try {
    const { response, body } = await fetchJsonWithTimeout(url.toString(), minimaRpcRequestOptions(), timeoutMs);
    return {
      ok: response.ok,
      status: response.status,
      command: redactSecrets(command),
      body: redactStrings(body)
    };
  } catch (error) {
    throw redactError(error);
  }
}
