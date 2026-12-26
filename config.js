import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT || 3000),
  databaseUrl: process.env.DATABASE_URL || '',
  pgliteDir: process.env.PGLITE_DIR ?? './.pgdata',
  llm: {
    baseUrl: process.env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || '',
    priceIn: Number(process.env.LLM_PRICE_IN_PER_M || 0),
    priceOut: Number(process.env.LLM_PRICE_OUT_PER_M || 0),
  },
  simStepSeconds: Number(process.env.SIM_STEP_SECONDS || 30),
  enforceHours: process.env.ENFORCE_HOURS === 'true',
  confirmTtlSeconds: Number(process.env.CONFIRM_TTL_SECONDS || 300),
  highValueLimit: 2000,
  secureCookies: process.env.NODE_ENV === 'production',
};
