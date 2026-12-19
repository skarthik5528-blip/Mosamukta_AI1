import dotenv from 'dotenv';
dotenv.config();
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { chatAssistantService } from './chatService.js';
import { createFeedRouter } from './feedRoutes.js';
import {
  combinedAnalysisService,
  getConfiguredModels,
  imageAnalysisService,
  isGroqKeyConfigured,
  linkAnalysisService,
  messageAnalysisService,
  sanitizeText,
  testGroqConnection,
} from './groqService.js';
import {
  INVALID_MESSAGE_USER_PROMPT,
  validateMessageRelevance,
} from './messageRelevanceService.js';
import { startPiperWorker, stopPiperWorker } from './piperBridge.js';
import { getPiperHealth, synthesizePiperSpeech } from './ttsService.js';
import type { UILanguage } from '../src/types/analysis.js';

function parseUiLang(raw: unknown): UILanguage {
  const s = String(raw || 'en');
  return ['en', 'kn', 'hi', 'te', 'ta'].includes(s) ? (s as UILanguage) : 'en';
}

const AI_RATE_LIMIT_WINDOW_MS = 60_000;
const AI_RATE_LIMIT_MAX = 40;

export function createServerApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api/tts', express.json({ limit: '24kb' }));
  app.use(express.json({ limit: '4500kb' }));

  const rateLimitStore = new Map<string, number[]>();

  // Security headers + Production-ready CORS middleware
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(self), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: data:; connect-src 'self' https:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const allowedRaw =
      process.env.ALLOWED_ORIGINS ||
      process.env.VITE_PUBLIC_APP_URL ||
      'http://localhost:5173,http://127.0.0.1:5173';
    const allowedSet = new Set(
      allowedRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    if (process.env.RENDER_EXTERNAL_URL) {
      allowedSet.add(process.env.RENDER_EXTERNAL_URL);
    }
    const origin = req.headers.origin;
    const isLocalOrigin = Boolean(
      origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
    );
    const allowWildcard = process.env.NODE_ENV !== 'production' && allowedSet.has('*');
    if (origin && (allowWildcard || allowedSet.has(origin) || isLocalOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-user-id');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Rate limit expensive AI, image, and TTS endpoints
  const enforceAiRateLimit: express.RequestHandler = (req, res, next) => {
    const ip =
      String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
      req.socket.remoteAddress ||
      'unknown';
    const now = Date.now();
    const recent = (rateLimitStore.get(ip) || []).filter(
      (ts) => now - ts < AI_RATE_LIMIT_WINDOW_MS
    );
    if (recent.length >= AI_RATE_LIMIT_MAX) {
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Too many requests. Please wait a moment before trying again.',
      });
      return;
    }
    recent.push(now);
    rateLimitStore.set(ip, recent);
    next();
  };

  app.use(['/api/ai', '/api/analyze', '/api/test-connection'], enforceAiRateLimit);

  const ttsRateLimitStore = new Map<string, number[]>();
  app.use('/api/tts', (req, res, next) => {
    if (req.method !== 'POST' || req.path !== '/') {
      next();
      return;
    }
    const ip =
      String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
      req.socket.remoteAddress ||
      'unknown';
    const now = Date.now();
    const recent = (ttsRateLimitStore.get(ip) || []).filter(
      (timestamp) => now - timestamp < AI_RATE_LIMIT_WINDOW_MS
    );
    if (recent.length >= 10) {
      res.status(429).json({
        ok: false,
        code: 'TTS_RATE_LIMITED',
        error: 'Too many speech requests. Please wait a moment before trying again.',
      });
      return;
    }
    recent.push(now);
    ttsRateLimitStore.set(ip, recent);
    next();
  });

  app.use('/api/tts', (error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    const status = (error as { status?: number } | null)?.status;
    if (status === 413 || (error as { type?: string } | null)?.type === 'entity.too.large') {
      res.status(413).json({
        ok: false,
        code: 'TTS_REQUEST_TOO_LARGE',
        error: 'The speech request is too large.',
      });
      return;
    }
    if (error instanceof SyntaxError && 'body' in error) {
      res.status(400).json({ ok: false, code: 'INVALID_JSON', error: 'Malformed JSON request body.' });
      return;
    }
    next(error);
  });

  const handleHealth = async (_req: express.Request, res: express.Response) => {
    const { textModel, visionModel } = getConfiguredModels();
    const tts = await getPiperHealth();
    res.status(200).json({
      success: true,
      status: 'healthy',
      message: 'Mosamukta AI backend is running.',
      groqConfigured: isGroqKeyConfigured(),
      ttsConfigured: tts.configured,
      ttsReady: tts.ready,
      ttsProvider: 'piper',
      textModel,
      visionModel,
    });
  };

  app.get('/health', handleHealth);
  app.get('/api/health', handleHealth);

  app.post('/api/test-connection', async (_req, res) => {
    const result = await testGroqConnection();
    res.status(result.success ? 200 : result.status).json(result);
  });

  // Shared handler for relevance-validated message fraud analysis
  const handleAnalyzeMessage = async (req: express.Request, res: express.Response) => {
    const body = req.body as { message?: unknown; uiLang?: unknown };
    const cleaned = sanitizeText(body?.message, 4000);
    if (cleaned.length < 2) {
      res.status(200).json({
        ok: false,
        code: 'INVALID_MESSAGE',
        category: 'UNREADABLE_OR_INVALID',
        error: INVALID_MESSAGE_USER_PROMPT,
      });
      return;
    }

    // Step 1: Semantic relevance validation via Groq
    const rel = await validateMessageRelevance(cleaned);
    if (!rel.ok || !rel.data) {
      res.status(rel.status).json({
        ok: false,
        code: rel.code,
        error: rel.errorMessage,
        rateLimitInfo: rel.rateLimitInfo,
      });
      return;
    }

    if (
      rel.data.category === 'NON_FINANCIAL' ||
      rel.data.category === 'UNREADABLE_OR_INVALID'
    ) {
      res.status(200).json({
        ok: false,
        code: 'INVALID_MESSAGE',
        category: rel.data.category,
        error: INVALID_MESSAGE_USER_PROMPT,
      });
      return;
    }

    // Step 2: Run Groq fraud analysis for FINANCIAL_RELATED or INSUFFICIENT_CONTEXT
    const result = await messageAnalysisService({
      message: cleaned,
      uiLang: parseUiLang(body?.uiLang),
    });
    if (!result.ok || !result.data) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        error: result.errorMessage,
        rateLimitInfo: result.rateLimitInfo,
      });
      return;
    }

    if (rel.data.category === 'INSUFFICIENT_CONTEXT') {
      result.data.limitations = [
        'Short or incomplete message: provide the complete message (including sender or links) for a more reliable assessment.',
        ...result.data.limitations,
      ];
    }

    res.json({
      ok: true,
      relevanceCategory: rel.data.category,
      data: result.data,
      rateLimitInfo: result.rateLimitInfo,
    });
  };

  app.post('/api/ai/analyze-message', handleAnalyzeMessage);
  app.post('/api/analyze/message', handleAnalyzeMessage);

  // Separate Groq-powered AI Doubt-Clearing Chatbot endpoint
  app.post('/api/ai/chat', async (req, res) => {
    const body = req.body as {
      message?: unknown;
      conversationHistory?: unknown;
      imageDataUrl?: unknown;
      documentText?: unknown;
      documentName?: unknown;
      uiLang?: unknown;
      consent?: unknown;
    };
    const result = await chatAssistantService({
      message: body?.message,
      conversationHistory: body?.conversationHistory,
      imageDataUrl: body?.imageDataUrl,
      documentText: body?.documentText,
      documentName: body?.documentName,
      uiLang: parseUiLang(body?.uiLang),
      consent: body?.consent === true,
    });

    if (!result.ok || !result.data) {
      res.status(result.status).json({
        success: false,
        code: result.code,
        error: result.errorMessage,
        rateLimitInfo: result.rateLimitInfo,
      });
      return;
    }

    res.json({
      success: true,
      reply: result.data.reply,
      model: result.data.model,
      rateLimitInfo: result.rateLimitInfo,
    });
  });

  app.post('/api/analyze/link', async (req, res) => {
    const body = req.body as {
      url?: unknown;
      associatedMessage?: unknown;
      claimedLender?: unknown;
      uiLang?: unknown;
      consent?: unknown;
    };
    const result = await linkAnalysisService({
      url: body?.url,
      associatedMessage: body?.associatedMessage,
      claimedLender: body?.claimedLender,
      uiLang: parseUiLang(body?.uiLang),
      consent: body?.consent === true,
    });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        error: result.errorMessage,
        rateLimitInfo: result.rateLimitInfo,
      });
      return;
    }
    res.json({ ok: true, data: result.data, rateLimitInfo: result.rateLimitInfo });
  });

  app.post('/api/analyze/image', async (req, res) => {
    const body = req.body as {
      imageDataUrl?: unknown;
      ocrHint?: unknown;
      uiLang?: unknown;
    };
    const result = await imageAnalysisService({
      imageDataUrl: body?.imageDataUrl,
      ocrHint: body?.ocrHint,
      uiLang: parseUiLang(body?.uiLang),
    });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        error: result.errorMessage,
        rateLimitInfo: result.rateLimitInfo,
      });
      return;
    }
    res.json({ ok: true, data: result.data, rateLimitInfo: result.rateLimitInfo });
  });

  app.post('/api/analyze/combined', async (req, res) => {
    const body = req.body as {
      message?: unknown;
      url?: unknown;
      imageDataUrl?: unknown;
      uiLang?: unknown;
      consent?: unknown;
    };
    const result = await combinedAnalysisService({
      message: body?.message,
      url: body?.url,
      imageDataUrl: body?.imageDataUrl,
      uiLang: parseUiLang(body?.uiLang),
      consent: body?.consent === true,
    });
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        error: result.errorMessage,
        rateLimitInfo: result.rateLimitInfo,
      });
      return;
    }
    res.json({ ok: true, data: result.data, rateLimitInfo: result.rateLimitInfo });
  });

  app.get('/api/tts/health', async (_req, res) => {
    const health = await getPiperHealth();
    res.status(health.status === 'available' ? 200 : 503).json(health);
  });

  app.post('/api/tts', async (req, res) => {
    const body = req.body as { text?: unknown; lang?: unknown };
    const controller = new AbortController();
    const abortWorkerRequest = () => controller.abort();
    res.once('close', () => {
      if (!res.writableEnded) abortWorkerRequest();
    });
    const result = await synthesizePiperSpeech({
      text: body?.text,
      lang: body?.lang,
    }, fetch, controller.signal);
    if (res.destroyed) return;
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        code: result.code,
        error: result.errorMessage,
      });
      return;
    }
    res
      .status(200)
      .set({
        'Content-Type': result.mimeType || 'audio/wav',
        'Cache-Control': 'no-store',
        'X-TTS-Language': result.languageCode || '',
        'X-TTS-Voice': result.voiceName || '',
      })
      .send(result.audio);
  });

  app.use('/api/feed', createFeedRouter());

  // Never let unknown /api/* routes fall through to the SPA fallback
  app.all(/^\/api(?:\/.*)?$/, (_req, res) => {
    res.status(404).json({ ok: false, error: 'API endpoint not found.' });
  });

  // Serve built React frontend from dist/ in production (or whenever dist/index.html exists)
  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const hasDistBuild = fs.existsSync(distIndexPath);

  if (process.env.NODE_ENV === 'production' && !hasDistBuild) {
    console.error(
      `[Mosamukta Startup Error] Missing production frontend build at ${distIndexPath}. Run "npm run build" before starting.`
    );
  }

  if (hasDistBuild) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api(?:\/|$)|\/health$).*/, (_req, res) => {
      res.sendFile(distIndexPath);
    });
  } else {
    app.get('/', (_req, res) => {
      const { textModel, visionModel } = getConfiguredModels();
      res.status(200).json({
        success: true,
        service: 'Mosamukta AI Backend',
        status: 'healthy',
        message: 'Mosamukta AI backend is running (frontend dist/ not built yet).',
        groqConfigured: isGroqKeyConfigured(),
        textModel,
        visionModel,
      });
    });
  }

  // Safe global error handler (never logs API keys or private message bodies)
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof SyntaxError && 'body' in err) {
        res.status(400).json({ ok: false, code: 'INVALID_JSON', error: 'Malformed JSON request body.' });
        return;
      }
      const statusErr = (err as { status?: number; type?: string } | null)?.status;
      if (statusErr === 413 || (err as { type?: string } | null)?.type === 'entity.too.large') {
        res.status(413).json({
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          error: 'Request payload exceeds the 4.5 MB limit.',
        });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Internal server error';
      console.error(`[Mosamukta Backend Error] ${req.method} ${req.path}: ${msg}`);
      if (!res.headersSent) {
        res.status(500).json({ ok: false, error: 'Internal server error.' });
      }
    }
  );

  return app;
}

const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') ||
    process.argv[1].endsWith('index.js') ||
    process.argv[1].endsWith('index.mjs'));

if (isMain) {
  const distIndexPath = path.resolve(process.cwd(), 'dist', 'index.html');
  if (process.env.NODE_ENV === 'production' && !fs.existsSync(distIndexPath)) {
    console.error(
      `[Fatal] Frontend build missing at ${distIndexPath}. Run "npm ci && npm run build" first.`
    );
    process.exit(1);
  }
  startPiperWorker();
  process.once('SIGINT', stopPiperWorker);
  process.once('SIGTERM', stopPiperWorker);
  const port = Number(process.env.PORT) || 8787;
  const app = createServerApp();
  app.listen(port, '0.0.0.0', () => {
    console.info(`Mosamukta AI server listening on http://0.0.0.0:${port}`);
  });
}
