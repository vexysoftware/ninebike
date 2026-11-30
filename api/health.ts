// Vercel: /health (sem segredos).
import { healthReport } from '../src/health.js';
import { apiDatabaseUrl } from './_env.js';

export default {
  async fetch(): Promise<Response> {
    return healthReport(process.env, apiDatabaseUrl(process.env), 'vercel');
  },
};
