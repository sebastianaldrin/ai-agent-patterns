/**
 * POST /api/llm
 *
 * Validates the caller's license, forwards the request to your upstream LLM
 * provider (default: OpenAI-compatible — Together.ai / OpenAI / Groq), and
 * meters usage in Supabase.
 *
 * Headers:
 *   X-License-Key: <FT-... or BA-...>
 *
 * Body: an OpenAI-format chat completion request.
 */
import { VercelRequest, VercelResponse } from '@vercel/node';
import { validateLicenseKey, incrementUsage, getUsageStats } from '../lib/db';
import { APIResponse, OpenAIChatRequest } from '../types';

const PROVIDER_API_KEY = process.env.LLM_PROVIDER_API_KEY;
const PROVIDER_BASE = process.env.LLM_PROVIDER_BASE_URL || 'https://api.openai.com/v1';
const PROVIDER_NAME = process.env.LLM_PROVIDER_NAME || 'openai';

// Edit to match your contract with the upstream. Values shown for Together.ai
// Qwen3-235B. ALWAYS verify against the provider's current pricing.
const INPUT_USD_PER_M = parseFloat(process.env.INPUT_USD_PER_M ?? '0.20');
const OUTPUT_USD_PER_M = parseFloat(process.env.OUTPUT_USD_PER_M ?? '0.60');

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  try {
    const licenseKey = req.headers['x-license-key'] as string | undefined;
    if (!licenseKey) {
      return res.status(401).json({ success: false, error: 'License key required' });
    }
    if (!PROVIDER_API_KEY) {
      return res.status(500).json({ success: false, error: 'Upstream provider not configured' });
    }

    const { valid, error: validationError } = await validateLicenseKey(licenseKey);
    if (!valid) {
      return res.status(401).json({ success: false, error: validationError ?? 'Invalid license' });
    }

    const body = req.body as OpenAIChatRequest;
    if (!body?.model || !body?.messages) {
      return res.status(400).json({ success: false, error: 'model and messages required' });
    }
    if (body.tools?.length && !body.tool_choice) body.tool_choice = 'auto';

    const upstream = await fetch(`${PROVIDER_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${PROVIDER_API_KEY}`,
      },
      body: JSON.stringify(body),
    });

    if (!upstream.ok) {
      const text = await upstream.text();
      return res.status(upstream.status).json({
        success: false,
        error: `Upstream error ${upstream.status}: ${text}`,
      });
    }

    const data = (await upstream.json()) as any;
    const usage = data?.usage ?? {};
    const inputTokens = usage.prompt_tokens ?? estimateTokens(JSON.stringify(body.messages));
    const outputTokens = usage.completion_tokens ?? estimateTokens(data?.choices?.[0]?.message?.content ?? '');
    const totalTokens = inputTokens + outputTokens;
    const costCents = Math.ceil((inputTokens / 1_000_000) * INPUT_USD_PER_M * 100)
                    + Math.ceil((outputTokens / 1_000_000) * OUTPUT_USD_PER_M * 100);

    await incrementUsage(licenseKey, PROVIDER_NAME, '/v1/chat/completions', costCents, totalTokens);
    const stats = await getUsageStats(licenseKey);

    const out: APIResponse = {
      success: true,
      data,
      usage: stats && {
        requests_used: stats.requests_used,
        requests_limit: stats.requests_limit,
        requests_remaining: stats.requests_remaining,
        subscription_tier: stats.subscription_tier,
      },
    };
    return res.status(200).json(out);
  } catch (e) {
    console.error('LLM proxy error:', e);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

function estimateTokens(text: string): number {
  return Math.ceil((text?.length ?? 0) / 4);
}

export const config = {
  api: { bodyParser: { sizeLimit: '4mb' } },
};
