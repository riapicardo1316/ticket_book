/**
 * Model Registry
 *
 * Catalogs available AI models and their auth profiles.
 * Supports per-user model selection and automatic failover.
 */

export interface ModelProfile {
  provider: 'anthropic' | 'openai' | 'google' | 'ollama' | 'openrouter' | 'bedrock';
  model: string;
  displayName: string;
  envKey: string; // Env var name for API key
  openrouterModelId?: string; // Model ID passed to OpenRouter API (provider == 'openrouter' only)
  maxTokens?: number;
  priority: number; // Lower = preferred. Used for failover ordering.
}

const MODELS: ModelProfile[] = [
  {
    // Primary: Amazon Nova Lite via Bedrock — cheap, fast, native tool calling
    provider: 'bedrock',
    model: 'amazon.nova-lite-v1:0',
    displayName: 'Amazon Nova Lite',
    envKey: 'AWS_BEDROCK_API_KEY',
    priority: 1,
  },
  {
    // Fallback: Amazon Nova Pro — more capable for complex tasks
    provider: 'bedrock',
    model: 'amazon.nova-pro-v1:0',
    displayName: 'Amazon Nova Pro',
    envKey: 'AWS_BEDROCK_API_KEY',
    priority: 2,
  },
  {
    // Cheap option: Nova Micro — ultra fast for scheduled tasks
    provider: 'bedrock',
    model: 'amazon.nova-micro-v1:0',
    displayName: 'Amazon Nova Micro',
    envKey: 'AWS_BEDROCK_API_KEY',
    priority: 3,
  },
  {
    provider: 'anthropic',
    model: 'claude-sonnet-4-5-20250929',
    displayName: 'Claude Sonnet 4.5',
    envKey: 'ANTHROPIC_API_KEY',
    priority: 10,
  },
  {
    provider: 'anthropic',
    model: 'claude-opus-4-6',
    displayName: 'Claude Opus 4.6',
    envKey: 'ANTHROPIC_API_KEY',
    priority: 11,
  },
  {
    provider: 'openai',
    model: 'gpt-4o',
    displayName: 'GPT-4o',
    envKey: 'OPENAI_API_KEY',
    priority: 20,
  },
  {
    provider: 'google',
    model: 'gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro',
    envKey: 'GOOGLE_AI_API_KEY',
    priority: 30,
  },
];

/**
 * Get all available models (those with valid API keys).
 */
export function getAvailableModels(): ModelProfile[] {
  return MODELS.filter((m) => !!process.env[m.envKey]);
}

/**
 * Get a model profile by model ID.
 */
export function getModel(modelId: string): ModelProfile | undefined {
  return MODELS.find((m) => m.model === modelId);
}

/**
 * Get the next model in failover chain after the given model.
 */
export function getFailoverModel(
  currentModelId: string,
): ModelProfile | undefined {
  const available = getAvailableModels();
  const currentIdx = available.findIndex((m) => m.model === currentModelId);
  if (currentIdx === -1 || currentIdx >= available.length - 1) return undefined;
  return available[currentIdx + 1];
}

/**
 * Get all models as a catalog (for API response).
 */
export function getModelCatalog(): {
  model: string;
  displayName: string;
  provider: string;
  available: boolean;
}[] {
  return MODELS.map((m) => ({
    model: m.model,
    displayName: m.displayName,
    provider: m.provider,
    available: !!process.env[m.envKey],
  }));
}
