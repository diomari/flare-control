import type { InboundMessage, MessageTarget, OutboundMessage, OutboundMessageResult, PlatformAdapter } from "@agentic/core";

const TELEGRAM_TEXT_LIMIT = 4096;
const TELEGRAM_TRUNCATION_SUFFIX = "…";

type TelegramMessage = {
  message_id: number;
  text?: string;
  caption?: string;
  chat: { id: number | string; title?: string; username?: string };
  from?: { id: number | string; username?: string; first_name?: string };
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: {
    id: string;
    data?: string;
    message?: TelegramMessage;
    from?: { id: number | string; username?: string };
  };
};

export class TelegramAdapter implements PlatformAdapter {
  constructor(private readonly botToken?: string) {}

  async normalizeInbound(request: { json<T = unknown>(): Promise<T> }): Promise<InboundMessage> {
    const update = await request.json<TelegramUpdate>();
    const message = update.message ?? update.edited_message ?? update.callback_query?.message;
    if (!message) {
      throw new Error("Unsupported Telegram update");
    }

    return {
      platform: "telegram",
      externalMessageId: String(update.callback_query?.id ?? message.message_id),
      channelExternalId: String(message.chat.id),
      senderExternalId: String(update.callback_query?.from?.id ?? message.from?.id ?? "unknown"),
      text: update.callback_query?.data ?? message.text ?? message.caption ?? "",
      raw: update
    };
  }

  async sendMessage(target: MessageTarget, message: OutboundMessage): Promise<OutboundMessageResult> {
    if (!this.botToken) {
      throw new Error("TELEGRAM_BOT_TOKEN is not configured");
    }

    return this.requestTelegramApi<TelegramSendMessageResponse>("sendMessage", {
      chat_id: target.channelExternalId,
      text: clampTelegramText(message.text, TELEGRAM_TEXT_LIMIT).text,
    });
  }

  async editMessageText(
    target: MessageTarget,
    messageId: string,
    message: OutboundMessage,
  ): Promise<OutboundMessageResult> {
    if (!this.botToken) {
      throw new Error("TELEGRAM_BOT_TOKEN is not configured");
    }

    return this.requestTelegramApi<TelegramEditMessageResponse>("editMessageText", {
      chat_id: target.channelExternalId,
      message_id: Number(messageId),
      text: clampTelegramText(message.text, TELEGRAM_TEXT_LIMIT).text,
    });
  }

  private async requestTelegramApi<TResponse extends TelegramApiResponse>(
    method: string,
    payload: Record<string, unknown>,
  ): Promise<OutboundMessageResult> {
    const response = await fetch(`https://api.telegram.org/bot${this.botToken}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json<TResponse>();
    if (!response.ok || !data.ok) {
      throw new Error(`Telegram ${method} failed with ${response.status}`);
    }
    return {
      externalMessageId: data.result?.message_id ? String(data.result.message_id) : undefined,
      raw: data,
    };
  }
}

type TelegramApiResponse = {
  ok: boolean;
  result?: {
    message_id?: number;
  };
};

type TelegramSendMessageResponse = TelegramApiResponse;
type TelegramEditMessageResponse = TelegramApiResponse;

export function verifyTelegramSecret(request: { headers: Headers }, expectedSecret?: string): boolean {
  if (!expectedSecret) return true;
  const actual = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  return timingSafeEqual(actual, expectedSecret);
}

function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.byteLength !== right.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < left.byteLength; i += 1) {
    diff |= left[i] ^ right[i];
  }
  return diff === 0;
}

function clampTelegramText(text: string, maxUnits: number): { text: string; truncated: boolean } {
  if (text.length <= maxUnits) return { text, truncated: false };

  const suffixUnits = TELEGRAM_TRUNCATION_SUFFIX.length;
  const targetUnits = Math.max(0, maxUnits - suffixUnits);
  let output = "";
  let usedUnits = 0;

  for (const char of text) {
    const charUnits = char.length;
    if (usedUnits + charUnits > targetUnits) break;
    output += char;
    usedUnits += charUnits;
  }

  return {
    text: `${output}${TELEGRAM_TRUNCATION_SUFFIX}`,
    truncated: true
  };
}
