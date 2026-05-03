import type {
  InboundMessage,
  MessageTarget,
  OutboundMessage,
  OutboundMessageResult,
  PlatformAdapter,
} from "@agentic/core";

type SmsGateWebhookBody = {
  deviceId?: string;
  event?: string;
  id?: string;
  payload?: {
    messageId?: string;
    message?: string;
    sender?: string | null;
    recipient?: string | null;
    simNumber?: number | null;
    receivedAt?: string;
  };
  webhookId?: string;
};

type SmsAdapterOptions = {
  baseUrl?: string;
  username?: string;
  password?: string;
  deviceId?: string;
  simNumber?: number;
};

export class SmsAdapter implements PlatformAdapter {
  constructor(private readonly options: SmsAdapterOptions = {}) {}

  async normalizeInbound(request: {
    json<T = unknown>(): Promise<T>;
  }): Promise<InboundMessage> {
    const body = await request.json<SmsGateWebhookBody>();
    if (body.event !== "sms:received") {
      throw new Error(`Unsupported SMS event: ${body.event ?? "unknown"}`);
    }
    const sender = normalizeSmsPhoneNumber(body.payload?.sender ?? body.payload?.recipient ?? "");
    if (!sender) {
      throw new Error("Inbound SMS is missing sender phone number");
    }

    return {
      platform: "sms",
      externalMessageId: String(
        body.payload?.messageId ?? body.id ?? crypto.randomUUID(),
      ),
      channelExternalId: sender,
      senderExternalId: sender,
      text: String(body.payload?.message ?? ""),
      raw: body,
    };
  }

  async sendMessage(
    target: MessageTarget,
    message: OutboundMessage,
  ): Promise<OutboundMessageResult> {
    const baseUrl = this.options.baseUrl?.replace(/\/$/, "");
    if (!baseUrl) {
      throw new Error("SMSGATE_API_BASE_URL is not configured");
    }
    if (!this.options.username || !this.options.password) {
      throw new Error("SMSGATE_API_USERNAME and SMSGATE_API_PASSWORD are required");
    }
    if (!this.options.deviceId) {
      throw new Error("SMSGATE deviceId is not configured for SMS delivery");
    }

    const response = await fetch(
      `${baseUrl}/3rdparty/v1/messages?skipPhoneValidation=true&deviceActiveWithin=12`,
      {
        method: "POST",
        headers: {
          authorization: `Basic ${btoa(
            `${this.options.username}:${this.options.password}`,
          )}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          textMessage: {
            text: message.text,
          },
          deviceId: this.options.deviceId,
          phoneNumbers: [normalizeSmsPhoneNumber(target.channelExternalId)],
          ...(typeof this.options.simNumber === "number"
            ? { simNumber: this.options.simNumber }
            : {}),
          ttl: 3600,
          priority: 100,
        }),
      },
    );
    const data = await response.json<{
      id?: string;
      messageId?: string;
      requestId?: string;
      [key: string]: unknown;
    }>();
    if (!response.ok) {
      throw new Error(`SMSGate send failed with ${response.status}`);
    }

    return {
      externalMessageId: String(data.messageId ?? data.id ?? data.requestId ?? ""),
      raw: data,
    };
  }
}

export async function verifySmsGateSignature(
  request: { headers: Headers },
  rawBody: string,
  signingKey?: string,
) : Promise<boolean> {
  if (!signingKey) return true;
  const signature = request.headers.get("x-signature")?.trim().toLowerCase() ?? "";
  const timestamp = request.headers.get("x-timestamp") ?? "";
  if (!signature || !timestamp) return false;

  const timestampSeconds = Number(timestamp);
  if (!Number.isFinite(timestampSeconds)) return false;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > 300) return false;

  const expected = await hmacSha256Hex(signingKey, `${rawBody}${timestamp}`);
  if (expected.length !== signature.length) return false;
  return timingSafeHexEqual(expected, signature);
}

export function normalizeSmsPhoneNumber(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const keepPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/[^\d]/g, "");
  return keepPlus ? `+${digits}` : digits;
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const keyData = new TextEncoder().encode(secret);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(message),
  );
  return bufferToHex(signature);
}

function timingSafeHexEqual(leftHex: string, rightHex: string): boolean {
  const left = hexToBytes(leftHex);
  const right = hexToBytes(rightHex);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left[index] ^ right[index];
  }
  return diff === 0;
}

function hexToBytes(value: string): Uint8Array {
  const normalized = value.toLowerCase();
  const bytes = new Uint8Array(normalized.length / 2);
  for (let index = 0; index < normalized.length; index += 2) {
    bytes[index / 2] = Number.parseInt(normalized.slice(index, index + 2), 16);
  }
  return bytes;
}

function bufferToHex(value: ArrayBuffer): string {
  return Array.from(new Uint8Array(value))
    .map((item) => item.toString(16).padStart(2, "0"))
    .join("");
}
