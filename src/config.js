import 'dotenv/config';

function require_env(name) {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

function optional_env(name, fallback) {
  return process.env[name] ?? fallback;
}

export const config = {
  port: parseInt(optional_env('PORT', '3000'), 10),
  corsOrigin: optional_env('CORS_ORIGIN', '*'),

  anthropicApiKey: optional_env('ANTHROPIC_API_KEY', ''),
  geminiApiKey:    optional_env('GEMINI_API_KEY', ''),

  defaultModel:  optional_env('DEFAULT_MODEL', 'claude'),
  claudeModel:   optional_env('CLAUDE_MODEL', 'claude-sonnet-4-6'),
  geminiModel:   optional_env('GEMINI_MODEL', 'gemini-2.5-flash'),

  jwtSecret: optional_env('JWT_SECRET', 'dev-secret-change-me'),

  redisHost:        optional_env('REDIS_HOST', '127.0.0.1'),
  redisPort:        parseInt(optional_env('REDIS_PORT', '6379'), 10),
  sessionTtlSeconds: parseInt(optional_env('SESSION_TTL_SECONDS', '86400'), 10),

  lmsApiBaseUrl:   optional_env('LMS_API_BASE_URL', 'https://teams.learnato.in'),
  lmsApiAuthToken: optional_env('LMS_API_AUTH_TOKEN', ''),

  maxAgentSteps:      parseInt(optional_env('MAX_AGENT_STEPS', '15'), 10),
  toolTimeoutMs:      parseInt(optional_env('TOOL_TIMEOUT_MS', '30000'), 10),
  defaultTokenBudget: parseInt(optional_env('DEFAULT_TOKEN_BUDGET', '500000'), 10),
};
