// Vercel: /health (sem segredos).
import { healthReport } from '../src/health.js';
import { apiDatabaseUrl } from './_env.js';

export default {
  async fetch(): Promise<Response> {
    let connection: string | undefined;
    try {
      connection = apiDatabaseUrl(process.env);
    } catch {
      console.error('health db configuration invalid');
    }
    return healthReport(process.env, connection, 'vercel');
  },
};
