export interface LicenseKey {
  id: string;
  license_key: string;
  user_email: string;
  subscription_tier: string;
  requests_limit: number;
  requests_used: number;
  current_period_start: string;
  current_period_end: string;
  status: 'active' | 'cancelled' | 'expired' | 'suspended';
  external_sale_id?: string;
  created_at: string;
  updated_at: string;
}

export interface UsageRecord {
  id: string;
  license_key: string;
  provider: string;
  endpoint: string;
  tokens_used?: number;
  cost_cents: number;
  timestamp: string;
  request_id: string;
}

export interface SubscriptionTier {
  tier: string;
  requests_limit: number;
  price_cents: number;
  name: string;
  description: string;
}

export interface APIResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  usage?: {
    requests_used: number;
    requests_limit: number;
    requests_remaining: number;
    subscription_tier?: string;
  };
}

export interface OpenAIChatRequest {
  model: string;
  messages: Array<{
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string | any[];
    tool_call_id?: string;
  }>;
  max_tokens?: number;
  temperature?: number;
  tools?: any[];
  tool_choice?: string | object;
  stream?: boolean;
}

// Tier definitions — edit these to match your pricing.
export const SUBSCRIPTION_TIERS: Record<string, SubscriptionTier> = {
  free: {
    tier: 'free',
    requests_limit: 100,
    price_cents: 0,
    name: 'Free',
    description: '100 requests per month',
  },
  pro: {
    tier: 'pro',
    requests_limit: 1500,
    price_cents: 2500,
    name: 'Pro',
    description: '1,500 requests per month, $0.02/request overage',
  },
};
