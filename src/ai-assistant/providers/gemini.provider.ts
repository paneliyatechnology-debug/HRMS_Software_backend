import { Injectable } from '@nestjs/common';
import { GoogleGenAI, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import type { AiHealthStatus } from '../ai.model.js';

export interface GeminiChatMessage {
  role: 'user' | 'model';
  text: string;
}

export interface GeminiFunctionCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiTurnResult {
  text: string;
  functionCalls: GeminiFunctionCall[];
  modelParts: Part[];
}

export class GeminiQuotaError extends Error {
  readonly statusCode = 429;
  constructor(message = 'Gemini free-tier quota or rate limit reached. Please wait a minute and try again.') {
    super(message);
    this.name = 'GeminiQuotaError';
  }
}

function isQuotaError(err: unknown): boolean {
  const e = err as { status?: number; code?: number; message?: string } | null;
  if (!e) return false;
  if (e.status === 429 || e.code === 429) return true;
  const msg = String(e.message || '').toLowerCase();
  return msg.includes('429') || msg.includes('quota') || msg.includes('resource_exhausted') || msg.includes('rate limit');
}

function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      const abortErr = new Error('Generation aborted');
      abortErr.name = 'AbortError';
      reject(abortErr);
      return;
    }

    const timer = setTimeout(() => {
      const err = new Error('AI request timed out. Please try again.');
      err.name = 'TimeoutError';
      reject(err);
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      const abortErr = new Error('Generation aborted');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (val) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

@Injectable()
export class GeminiProvider {
  private cachedHealth: { at: number; status: AiHealthStatus } | null = null;
  private client: GoogleGenAI | null = null;
  private clientKey = '';

  isEnabled(): boolean {
    return String(process.env.AI_ASSISTANT_ENABLED ?? 'true').toLowerCase() !== 'false';
  }

  isStreamingEnabled(): boolean {
    return String(process.env.AI_STREAMING ?? 'true').toLowerCase() !== 'false';
  }

  getModel(): string {
    return (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  }

  getTimeoutMs(): number {
    const raw = Number(process.env.AI_REQUEST_TIMEOUT_MS || 30000);
    return Number.isFinite(raw) && raw >= 5000 ? raw : 30000;
  }

  private getApiKey(): string {
    return (process.env.GEMINI_API_KEY || '').trim();
  }

  private getClient(): GoogleGenAI {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured on the server.');
    }
    if (!this.client || this.clientKey !== apiKey) {
      this.client = new GoogleGenAI({
        apiKey,
        httpOptions: { apiVersion: 'v1beta' },
      });
      this.clientKey = apiKey;
    }
    return this.client;
  }

  async checkHealth(force = false): Promise<AiHealthStatus> {
    const enabled = this.isEnabled();
    const model = this.getModel();
    const apiKey = this.getApiKey();

    if (!enabled) {
      return {
        enabled: false,
        online: false,
        provider: 'gemini',
        model,
        modelAvailable: false,
        error: 'AI Assistant is disabled by configuration.',
      };
    }

    if (!apiKey) {
      return {
        enabled: true,
        online: false,
        provider: 'gemini',
        model,
        modelAvailable: false,
        error: 'GEMINI_API_KEY is missing in backend environment.',
      };
    }

    const now = Date.now();
    if (!force && this.cachedHealth && now - this.cachedHealth.at < 30_000) {
      return this.cachedHealth.status;
    }

    try {
      const ai = this.getClient();
      const modelName = model.startsWith('models/') ? model : `models/${model}`;
      await withTimeout(ai.models.get({ model: modelName }), 6000);
      const status: AiHealthStatus = {
        enabled: true,
        online: true,
        provider: 'gemini',
        model,
        modelAvailable: true,
      };
      this.cachedHealth = { at: now, status };
      return status;
    } catch (err: unknown) {
      const message = isQuotaError(err)
        ? 'Gemini API quota temporarily reached.'
        : (err as { message?: string })?.message || 'Unable to verify Gemini API connection.';
      const status: AiHealthStatus = {
        enabled: true,
        online: false,
        provider: 'gemini',
        model,
        modelAvailable: false,
        error: message,
      };
      this.cachedHealth = { at: now, status };
      return status;
    }
  }

  private getFallbackModels(primary: string): string[] {
    const chain = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-flash'];
    return [primary, ...chain.filter((m) => m !== primary)];
  }

  private isFallbackableError(err: unknown): boolean {
    if (isQuotaError(err)) return true;
    const e = err as { status?: number; code?: number; message?: string } | null;
    if (!e) return false;
    if (e.status === 503 || e.code === 503 || e.status === 404 || e.code === 404) return true;
    const msg = String(e.message || '').toLowerCase();
    return msg.includes('503') || msg.includes('high demand') || msg.includes('unavailable') || msg.includes('not found');
  }

  async generateTurn(params: {
    systemInstruction: string;
    contents: Content[];
    functionDeclarations?: FunctionDeclaration[];
    onToken?: (token: string) => void;
    signal?: AbortSignal;
  }): Promise<GeminiTurnResult> {
    const ai = this.getClient();
    const models = this.getFallbackModels(this.getModel());
    const timeoutMs = this.getTimeoutMs();
    const tools =
      params.functionDeclarations && params.functionDeclarations.length > 0
        ? [{ functionDeclarations: params.functionDeclarations }]
        : undefined;

    const config = {
      systemInstruction: params.systemInstruction,
      temperature: 0.2,
      maxOutputTokens: 1200,
      ...(tools ? { tools } : {}),
    };

    let lastErr: unknown;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      let emittedAnyToken = false;
      try {
        if (this.isStreamingEnabled() && params.onToken) {
          const stream = await withTimeout(
            ai.models.generateContentStream({
              model,
              contents: params.contents,
              config,
            }),
            timeoutMs,
            params.signal,
          );

          let fullText = '';
          const functionCalls: GeminiFunctionCall[] = [];
          const modelParts: Part[] = [];

          for await (const chunk of stream) {
            if (params.signal?.aborted) {
              const abortErr = new Error('Generation aborted');
              abortErr.name = 'AbortError';
              throw abortErr;
            }

            const parts = chunk.candidates?.[0]?.content?.parts || [];
            for (const part of parts) {
              modelParts.push(part);
              if (part.text && !part.thought) {
                emittedAnyToken = true;
                fullText += part.text;
                params.onToken(part.text);
              }
              if (part.functionCall?.name) {
                functionCalls.push({
                  id: part.functionCall.id,
                  name: part.functionCall.name,
                  args: (part.functionCall.args as Record<string, unknown>) || {},
                });
              }
            }
          }

          return { text: fullText, functionCalls, modelParts };
        }

        const response = await withTimeout(
          ai.models.generateContent({
            model,
            contents: params.contents,
            config,
          }),
          timeoutMs,
          params.signal,
        );

        const parts = response.candidates?.[0]?.content?.parts || [];
        let fullText = '';
        const functionCalls: GeminiFunctionCall[] = [];
        for (const part of parts) {
          if (part.text && !part.thought) fullText += part.text;
          if (part.functionCall?.name) {
            functionCalls.push({
              id: part.functionCall.id,
              name: part.functionCall.name,
              args: (part.functionCall.args as Record<string, unknown>) || {},
            });
          }
        }
        if (!fullText && response.text) {
          fullText = response.text;
        }
        if (fullText && params.onToken) {
          emittedAnyToken = true;
          params.onToken(fullText);
        }
        return { text: fullText, functionCalls, modelParts: parts };
      } catch (err: unknown) {
        lastErr = err;
        if (params.signal?.aborted || emittedAnyToken) throw err;
        if (i < models.length - 1 && this.isFallbackableError(err)) {
          continue;
        }
        if (isQuotaError(err)) {
          throw new GeminiQuotaError();
        }
        throw err;
      }
    }

    if (isQuotaError(lastErr)) throw new GeminiQuotaError();
    throw lastErr;
  }
}
