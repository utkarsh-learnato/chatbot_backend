import axios from 'axios';
import { config } from './config.js';
import { getActiveToken } from './userContext.js';

/**
 * Base Axios instance for all LMS API calls.
 *
 * Token strategy (in priority order):
 *  1. The current request's user JWT, stored via AsyncLocalStorage
 *     (set automatically by routes/chat.js for every agent run)
 *  2. LMS_API_AUTH_TOKEN from .env as fallback
 *
 * This means tools never need to think about auth — they just call lmsClient
 * and the right token is injected automatically for the current request.
 */
const lmsClient = axios.create({
  baseURL: config.lmsApiBaseUrl,
  timeout: config.toolTimeoutMs,
  headers: { 'Content-Type': 'application/json' },
});

// Inject the active user token on every outgoing request
lmsClient.interceptors.request.use((reqConfig) => {
  const token = getActiveToken();
  if (token) reqConfig.headers.Authorization = `Bearer ${token}`;
  return reqConfig;
});

lmsClient.interceptors.response.use(
  (res) => res,
  (err) => {
    err.lmsMessage =
      err.response?.data?.message ||
      err.response?.data?.error ||
      err.message;
    return Promise.reject(err);
  }
);

export default lmsClient;
