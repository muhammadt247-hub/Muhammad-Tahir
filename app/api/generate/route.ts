import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { AI_CONFIG, isFallbackEligibleError } from '@/config/ai';
import { postProcessMetadata, postProcessPrompt } from '@/lib/generator/post-process';
import { requireUser } from '@/lib/supabase/server';
import { CREDIT_COSTS, MAX_IMAGES_PER_REQUEST } from '@/config/credits';
import { spendCredits, refundCredits, getBalance, InsufficientCreditsError } from '@/lib/credits';

import { DEFAULT_GROK_MODEL } from '@/config/models';
import { PLATFORM_SPECS, type PlatformId } from '@/config/platforms';

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err: any = new Error('Model took too long to respond');
      err.status = 503;
      reject(err);
    }, ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

const GenerateRequestSchema = z.object({
  provider: z.enum(['gemini', 'grok']).optional().default('gemini'),
  mode: z.enum(['metadata', 'prompt', 'retitle']).default('metadata'),
  images: z.array(z.string()).min(1),
  platform: z.enum(['general', 'adobe-stock', 'shutterstock', 'freepik']).default('adobe-stock'),
  titleMaxLength: z.number().default(100),
  descriptionLength: z.number().default(150),
  keywordsMaxCount: z.number().default(45),
  // What the file is: a still image (photo or illustration), a vector, or a frame from a video
  assetType: z.enum(['image', 'vector', 'video']).optional().default('image'),
  hasAlphaChannel: z.array(z.boolean()).optional().default([]),
  keywordStyle: z.enum(['mixed', 'single', 'double']).optional().default('mixed'),
  backgroundMode: z.enum(['auto', 'white', 'transparent']).optional().default('auto'),
  titlePrefix: z.string().optional().default(''),
  isPrefixEnabled: z.boolean().optional().default(false),
  titleSuffix: z.string().optional().default(''),
  isSuffixEnabled: z.boolean().optional().default(false),
  negativeTitleWords: z.string().optional().default(''),
  isNegativeTitleWordsEnabled: z.boolean().optional().default(false),
  negativeKeywords: z.string().optional().default(''),
  isNegativeKeywordsEnabled: z.boolean().optional().default(false),
  additionalKeywords: z.array(z.string()).optional().default([]),
  isAdditionalKeywordsEnabled: z.boolean().optional().default(false),
  promptMaxLength: z.number().default(500),
  negativePromptWords: z.string().optional().default(''),
  isNegativePromptWordsEnabled: z.boolean().optional().default(false),
  whiteBackground: z.boolean().optional().default(false),
  cameraParams: z.boolean().optional().default(false),
  promptPrefix: z.string().optional().default(''),
  isPromptPrefixEnabled: z.boolean().optional().default(false),
  promptSuffix: z.string().optional().default(''),
  isPromptSuffixEnabled: z.boolean().optional().default(false),
  model: z.string().optional(),
  apiKey: z.string().optional(),
  // Compliance & Quality extensions
  existingTitles: z.array(z.string()).optional().default([]),
  avoidTitles: z.array(z.string()).optional().default([]),
  currentTitle: z.string().optional(),
  reason: z.string().optional(),
  uniqueness: z.enum(['strict', 'normal', 'relaxed']).optional().default('normal'),
  contributorLanguage: z.string().optional().default('en'),
  isAiBatch: z.boolean().optional().default(false),
  customBlockedWords: z.array(z.string()).optional().default([]),
});

// Title limit per stock site: Adobe 150 (owner's choice, see config/platforms.ts), Freepik 100, others as chosen
function platformTitleMax(platform: string, requested: number): number {
  if (platform === 'adobe-stock') return Math.min(PLATFORM_SPECS['adobe-stock'].maxTitleLength, requested);
  if (platform === 'freepik') return Math.min(100, requested);
  return requested;
}

// Adobe Stock's 21 categories with short hints (official "Choose content categories" page, December 2026)
const ADOBE_CATEGORY_GUIDE =
  '1 Animals (animals, insects, pets), 2 Buildings and Architecture (homes, interiors, offices), 3 Business (offices, business concepts, finance, money), 4 Drinks, 5 The Environment (nature, weather, climate, sustainability), 6 States of Mind (emotions, abstract concepts, mental health), 7 Food, 8 Graphic Resources (backgrounds, textures, patterns, icons, symbols), 9 Hobbies and Leisure, 10 Industry (work, manufacturing, construction, energy), 11 Landscapes (vistas, cities, scenic views), 12 Lifestyle (people at home, work and play, daily life), 13 People (portraits of individuals), 14 Plants and Flowers, 15 Culture and Religion, 16 Science (research, medical, laboratory), 17 Social Issues, 18 Sports (sports and fitness), 19 Technology (computers, phones, devices), 20 Transport, 21 Travel (tourism, destinations, landmarks)';

// Keyword count the site accepts (50), never below 5
function platformKeywordMax(platform: string, requested: number): number {
  const spec = PLATFORM_SPECS[platform as PlatformId] ?? PLATFORM_SPECS['adobe-stock'];
  const n = Number.isFinite(requested) ? Math.round(requested) : spec.defaultKeywordsCount;
  return Math.min(spec.maxKeywordsCount, Math.max(5, n));
}

// Different rules for photos/illustrations, vectors and videos (Adobe's content types)
function assetTypeRules(assetType: string): string {
  if (assetType === 'video') {
    return `
14. This is ONE FRAME from a stock VIDEO. Write metadata for the video: describe the subject and the action or movement that the scene shows (for example walking, pouring, flying, timelapse of clouds), the setting and the mood. Never call it a photo, picture or image. Do not use the words "footage", "clip" or "video" as the only description, and do not add camera brand, resolution or frame rate.`;
  }
  if (assetType === 'vector') {
    return `
14. This is a VECTOR graphic (EPS, SVG or AI file shown as a preview). Describe the design: subject, style (flat, line art, outline, isometric, hand drawn, gradient), layout (seamless pattern, icon set, single icon, background, frame) and use (web design, presentation, print). Do not call it a photo. Include "vector" and "illustration" as keywords only once each, and never list file types.`;
  }
  return `
14. Decide whether this is a PHOTO (looks captured with a camera, real-world subjects) or an ILLUSTRATION (drawn, painted, 3D render or fantasy). Never call an illustration or a 3D render a photo, and never call a photo an illustration.`;
}

// Extra rules for the selected stock site, added to the AI instructions (kept short to keep requests fast)
function platformRules(platform: string): string {
  if (platform === 'adobe-stock') {
    return `
13. Adobe Stock: the first 10 keywords matter most for search, so put the main subject, action and setting first. The title is a short plain phrase without commas. Also give "category": the number of the ONE Adobe Stock category that best fits the core subject, context and intent: ${ADOBE_CATEGORY_GUIDE}. Example: a vet examining a dog is 1 (Animals) or 16 (Science) only if the medical work is the focus; people painting their home is 12 (Lifestyle).`;
  }
  if (platform === 'shutterstock') {
    return `
13. Shutterstock: the title is used as the description, so write it as one factual sentence or phrase that answers who, what and where. Do not just list keywords. No trademarks, product names or camera details.`;
  }
  if (platform === 'freepik') {
    return `
13. Freepik: one short clear title of about 35 to 100 characters, with no numbers or dates (except festivities) and no file types. Keywords: use only the main colour (or "colorful") instead of listing every colour, never repeat variants of the same word, and do not use prepositions or pronouns.`;
  }
  return '';
}

const MetadataResponseSchema = {
  type: 'object',
  properties: {
    metadataSets: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: 'Commercial microstock title, factual natural sentence under requested length.',
          },
          category: {
            type: 'integer',
            description: 'Adobe Stock category number from 1 to 21 that best fits the main subject.',
          },
          description: {
            type: 'string',
            description: 'Concise factual commercial description around requested length.',
          },
          keywords: {
            type: 'array',
            items: { type: 'string' },
            description: 'Up to 45 commercial keywords ordered strictly by importance and relevance.',
          },
          flags: {
            type: 'object',
            properties: {
              identifiablePerson: { type: 'boolean', description: 'True if visible recognizable person or face is shown.' },
              privateProperty: { type: 'boolean', description: 'True if visible private property, recognizable house, or modern architecture.' },
              visibleLogoOrBrand: { type: 'boolean', description: 'True if recognizable trademark or corporate brand is visible.' },
              visibleText: { type: 'boolean', description: 'True if visible readable text or typography appears.' },
              visibleTextOrLogo: { type: 'boolean', description: 'True if visible trademark, text, watermark, or brand appears.' },
              possibleEditorial: { type: 'boolean', description: 'True if public event, protest, landmark, or news event.' },
              showsAiConcept: { type: 'boolean', description: 'True ONLY if image subject is literally a robot, cyborg, neural network, or AI concept.' },
            },
            required: ['identifiablePerson', 'privateProperty', 'visibleLogoOrBrand', 'visibleText', 'possibleEditorial', 'showsAiConcept'],
          },
          flagReasons: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific short reason for any positive flag (e.g. "Text visible on sign").',
          },
        },
        required: ['title', 'description', 'keywords', 'flags'],
      },
    },
  },
  required: ['metadataSets'],
};

const PromptResponseSchema = {
  type: 'object',
  properties: {
    prompts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Atmospheric generative prompt describing subject, style, perspective, lighting, and composition.',
          },
        },
        required: ['prompt'],
      },
    },
  },
  required: ['prompts'],
};

const ZodMetadataOutput = z.object({
  metadataSets: z.array(
    z.object({
      title: z.string().default(''),
      description: z.string().default(''),
      keywords: z.array(z.string()).default([]),
      // Adobe Stock category 1-21; anything else is dropped (the column is then left empty and Adobe suggests one)
      category: z.coerce.number().int().min(1).max(21).optional().catch(undefined),
      flags: z
        .object({
          identifiablePerson: z.boolean().default(false),
          privateProperty: z.boolean().default(false),
          visibleLogoOrBrand: z.boolean().default(false),
          visibleText: z.boolean().default(false),
          visibleTextOrLogo: z.boolean().default(false),
          possibleEditorial: z.boolean().default(false),
          showsAiConcept: z.boolean().default(false),
        })
        .optional()
        .default({
          identifiablePerson: false,
          privateProperty: false,
          visibleLogoOrBrand: false,
          visibleText: false,
          visibleTextOrLogo: false,
          possibleEditorial: false,
          showsAiConcept: false,
        }),
      flagReasons: z.array(z.string()).optional().default([]),
    })
  ),
});

const ZodPromptOutput = z.object({
  prompts: z.array(
    z.object({
      prompt: z.string().default(''),
    })
  ),
});

function parseDataUri(dataUri: string): { mimeType: string; data: string } {
  const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: 'image/jpeg', data: dataUri };
}

function buildGeminiErrorResponse(lastError: unknown): NextResponse {
  const errMessage = lastError instanceof Error ? lastError.message : String(lastError || 'Gemini generation failed');
  const lowerMessage = errMessage.toLowerCase();

  const isRateLimit =
    errMessage.includes('429') ||
    lowerMessage.includes('quota') ||
    lowerMessage.includes('resource_exhausted') ||
    lowerMessage.includes('too many requests') ||
    lowerMessage.includes('perday') ||
    lowerMessage.includes('daily');

  const isDailyQuota =
    isRateLimit &&
    (errMessage.includes('PerDay') ||
      lowerMessage.includes('daily') ||
      lowerMessage.includes('day_quota') ||
      lowerMessage.includes('per day'));

  const isAuthError =
    /\b(400|401|403)\b/.test(errMessage) ||
    lowerMessage.includes('api_key_invalid') ||
    lowerMessage.includes('api key not valid') ||
    lowerMessage.includes('unauthenticated') ||
    lowerMessage.includes('permission_denied') ||
    (lowerMessage.includes('api key') && !isRateLimit);

  // Slow AI (our time limit ran out) is temporary: tell the browser so it waits and tries again
  const isSlow = lowerMessage.includes('too long') || lowerMessage.includes('is slow');

  // Extract retry wait duration in seconds if Gemini provided one
  const retryMatch = errMessage.match(/(?:retry in|retry after|wait)\s*([0-9.]+)\s*s/i);
  const retryAfterSeconds = retryMatch ? parseFloat(retryMatch[1]) : isRateLimit ? 30 : undefined;

  const headers: Record<string, string> = {};
  if (retryAfterSeconds) {
    headers['Retry-After'] = String(Math.ceil(retryAfterSeconds));
  }

  return NextResponse.json(
    {
      error: {
        code: isDailyQuota
          ? 'DAILY_QUOTA_EXHAUSTED'
          : isRateLimit
          ? 'RATE_LIMITED'
          : isAuthError
          ? 'INVALID_API_KEY'
          : isSlow
          ? 'TIMEOUT'
          : 'GENERATION_FAILED',
        message: errMessage,
        retryAfterSeconds,
        quotaType: isDailyQuota ? 'day' : isRateLimit ? 'minute' : undefined,
      },
    },
    {
      status: isRateLimit ? 429 : isAuthError ? 401 : isSlow ? 503 : 500,
      headers,
    }
  );
}

export async function POST(req: NextRequest) {
  let user: { id: string } | null = null;
  const requestId = crypto.randomUUID();
  let creditsToCharge = 0;
  let creditsRemaining = 0;
  let hasRefunded = false;

  const refundHelper = async (count: number, reason: string) => {
    if (creditsToCharge <= 0 || hasRefunded || count <= 0 || !user) return;
    hasRefunded = true;
    const refundAmount = count * CREDIT_COSTS.generatePerImage;
    try {
      creditsRemaining = await refundCredits(user.id, refundAmount, reason, requestId);
    } catch (refErr) {
      console.error('Failed to refund credits:', refErr);
    }
  };

  try {
    // 1. Login check
    // requireUser() returns an error response (not null) when nobody is logged in
    const auth = await requireUser();
    if (auth instanceof NextResponse) return auth;
    user = auth;

    // 2. Zod validation
    const rawBody = await req.json();
    const parsed = GenerateRequestSchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        { error: { code: 'INVALID_INPUT', message: 'Invalid request body', details: parsed.error.format() } },
        { status: 400 }
      );
    }

    const {
      provider = 'gemini',
      mode,
      images,
      platform,
      titleMaxLength,
      descriptionLength,
      keywordsMaxCount: requestedKeywords,
      assetType,
      hasAlphaChannel = [],
      keywordStyle,
      backgroundMode,
      titlePrefix,
      isPrefixEnabled,
      titleSuffix,
      isSuffixEnabled,
      negativeTitleWords,
      isNegativeTitleWordsEnabled,
      negativeKeywords,
      isNegativeKeywordsEnabled,
      additionalKeywords,
      isAdditionalKeywordsEnabled,
      promptMaxLength,
      negativePromptWords,
      isNegativePromptWordsEnabled,
      whiteBackground,
      cameraParams,
      promptPrefix,
      isPromptPrefixEnabled,
      promptSuffix,
      isPromptSuffixEnabled,
      model: requestedModel,
      apiKey: userApiKey,
      avoidTitles = [],
      currentTitle,
    } = parsed.data;
    // Never ask for more keywords than the selected site accepts (50)
    const keywordsMaxCount = platformKeywordMax(platform, requestedKeywords);

    // 4a. Count images on server from validated request body (reject < 1 or > MAX_IMAGES_PER_REQUEST)
    const imageCount = images.length;
    if (imageCount < 1 || imageCount > MAX_IMAGES_PER_REQUEST) {
      return NextResponse.json(
        {
          error: {
            code: 'INVALID_IMAGE_COUNT',
            message: `Images count must be between 1 and ${MAX_IMAGES_PER_REQUEST}. Received ${imageCount}.`,
          },
        },
        { status: 400 }
      );
    }

    // 4b. If no server key exists and request has no user key, return 503 BEFORE charging
    const trimmedUserApiKey = userApiKey?.trim();
    const serverApiKey = provider === 'grok'
      ? process.env.GROQ_API_KEY?.trim()
      : process.env.GEMINI_API_KEY?.trim();
    const apiKey = trimmedUserApiKey || serverApiKey;

    if (!apiKey) {
      return NextResponse.json(
        {
          error: {
            code: 'not_configured',
            message: provider === 'grok'
              ? 'Groq API key is not configured. Please add your Groq API key in the API Keys dialog.'
              : 'The Gemini service is not configured.',
          },
        },
        { status: 503 }
      );
    }

    // 4c. Always charge BEFORE calling Gemini: spendCredits(user.id, imageCount * CREDIT_COSTS.generatePerImage, "generate", requestId)
    // This applies whether the server key or the user's own key is used.
    creditsToCharge = imageCount * CREDIT_COSTS.generatePerImage;

    try {
      creditsRemaining = await spendCredits(user.id, creditsToCharge, 'generate', requestId);
    } catch (err: unknown) {
      // 4d. Return HTTP 402 on insufficient credits and do not call Gemini
      if (
        err instanceof InsufficientCreditsError ||
        (err as { code?: string })?.code === 'insufficient_credits' ||
        (err as { message?: string })?.message?.includes('insufficient_credits')
      ) {
        const insErr = err as Partial<InsufficientCreditsError>;
        const balance =
          typeof insErr?.balance === 'number' ? insErr.balance : await getBalance(user.id);
        const needed = typeof insErr?.needed === 'number' ? insErr.needed : creditsToCharge;
        return NextResponse.json(
          {
            error: {
              code: 'insufficient_credits',
              message: 'You do not have enough credits.',
              balance,
              needed,
            },
          },
          { status: 402 }
        );
      }
      throw err;
    }

    const modelName = requestedModel || process.env.GEMINI_MODEL || AI_CONFIG.DEFAULT_MODEL;

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
        timeout: 45000,
      },
    });

    // Construct image parts
    const imageParts = images.map((uri) => {
      const { mimeType, data } = parseDataUri(uri);
      return {
        inlineData: {
          mimeType,
          data,
        },
      };
    });

    let systemInstruction = '';
    let userPromptText = '';
    let responseSchema: typeof MetadataResponseSchema | typeof PromptResponseSchema;

    if (mode === 'metadata' || mode === 'retitle') {
      const prefixStr = isPrefixEnabled && titlePrefix ? titlePrefix.trim() + ' ' : '';
      const suffixStr = isSuffixEnabled && titleSuffix ? ' ' + titleSuffix.trim() : '';
      const fixedLen = prefixStr.length + suffixStr.length;
      const maxTitle = platformTitleMax(platform, titleMaxLength);
      const availableForAi = Math.max(15, maxTitle - fixedLen);
      const targetMin = Math.round(availableForAi * 0.85);
      const targetMax = availableForAi;

      systemInstruction = `You are an expert commercial microstock metadata generator for Adobe Stock, Shutterstock, and Freepik contributors.
CRITICAL RULES:
1. Describe ONLY what is directly visible in the image. Be concrete, commercial, and factual.
2. Title: A descriptive, meaningful commercial stock title. The core generated text must be between ${targetMin} and ${targetMax} characters (total combined limit including prefix/suffix is ${maxTitle} characters). Utilize the character budget fully and naturally with specific visual details (subject, count, colors, composition, setting). Avoid unnecessarily short titles. Use only letters, numbers, spaces, hyphens, and apostrophes. No commas, colons, symbols, quotes, or emoji. Never repeat a word or concept. Never start with "A photo of" or "An image of".
3. Keywords: Give up to ${keywordsMaxCount} distinct, relevant keywords, ordered by importance: the first 10 must be the strongest (main subject, action, setting, key concept). Then add relevant objects, materials, colors, clothing, activities, environments, industries, uses, and commercial concepts or buyer search terms ONLY when the image genuinely supports them. Use a natural mixture of single words and descriptive 2–3 word phrases according to the selected keyword style. Avoid duplicate words, singular/plural repeats, redundant phrases, irrelevant synonyms, and unsupported concepts. Never invent subjects, objects, places, people or concepts. Relevance matters more than quantity: if fewer keywords honestly describe the image, give fewer instead of adding generic filler.
4. FORBIDDEN: NEVER include brand names, trademarks, company names, camera gear, software names, real people names, or the word "stock".
5. NEVER use these banned title words: "${negativeTitleWords || ''}".
6. NEVER use these banned keywords: "${negativeKeywords || ''}".
7. Description: A concise, single factual sentence around ${descriptionLength} characters describing the subject and commercial context.
8. Keyword Relevance for AI: Do NOT include "ai" or "artificial intelligence" in keywords unless the image clearly depicts a robot, cyborg, neural network, or AI concept. If not about AI, omit all AI keywords.
9. Visual Compliance Audit (flags):
   - identifiablePerson: true if recognizable face or person is present.
   - privateProperty: true if recognizable private building, property, or artwork.
   - visibleLogoOrBrand: true if recognizable company trademark or brand logo is visible.
   - visibleText: true if visible written words, letters, or numbers appear.
   - visibleTextOrLogo: true if any visible text, watermark, numbers, brand name, or logo is present.
   - possibleEditorial: true if news event, editorial landmark, or unreleased public gathering.
   - showsAiConcept: true ONLY if the subject is explicitly robots, cyborgs, or artificial intelligence concept.
   - flagReasons: short specific reason for any positive flag (e.g. "Text visible on sign", "Logo on clothing").
10. All text must be in English. No objectionable or offensive language.
11. Output exactly one metadata set for each provided image in the exact same order.
12. Never write "AI generated", "generative AI", AI tool names (Midjourney, Stable Diffusion, DALL-E) or file types (JPG, PNG, EPS, PSD) in titles or keywords. Never name artists, real people, fictional characters, copyrighted works or government agencies, and never describe the scene as a real news event or name a real event that is not clearly shown.${platformRules(platform)}${assetTypeRules(assetType)}`;

      const recentAvoid = avoidTitles.slice(-40);
      let avoidClause = '';
      if (recentAvoid.length > 0) {
        avoidClause = ` These titles already exist in this batch: ${recentAvoid.map((t) => `"${t}"`).join(', ')}. Write a title that is completely different. Do not reuse their first three words or their sentence pattern. Describe what is visibly different in THIS image (subject, count, shapes, colors, style).`;
      }

      if (mode === 'retitle') {
        userPromptText = `Generate commercial microstock metadata sets for the ${images.length} provided image(s). A title rewrite was specifically requested to address: "${parsed.data.reason || 'Better commercial distinctiveness'}". The previous title "${currentTitle || ''}" must NOT be reused. Ensure titles are under ${maxTitle} chars.${avoidClause}`;
      } else {
        userPromptText = `Generate commercial microstock metadata sets for the ${images.length} provided image(s). Ensure titles are under ${maxTitle} chars and keywords are ordered by relevance.${avoidClause}`;
      }
      responseSchema = MetadataResponseSchema;

      // Keyword style and background options chosen by the user
      if (keywordStyle === 'single') {
        userPromptText += ' Keywords must be SINGLE words only: exactly one word per keyword, no phrases.';
      } else if (keywordStyle === 'double') {
        userPromptText += ' Keywords must be TWO-WORD phrases only: exactly two words per keyword (for example "wooden table").';
      } else {
        userPromptText += ' Use a natural mix of single words and short two-word phrases for keywords.';
      }
      if (backgroundMode === 'white') {
        userPromptText += ' The image has a pure white background. Do not write the background in the title or keywords, it is added automatically.';
      } else if (backgroundMode === 'transparent') {
        userPromptText += ' The image has a transparent background. Do not write the background in the title or keywords, it is added automatically.';
      }
    } else {
      systemInstruction = `You are an expert visual prompt engineer reverse-engineering images into detailed generative prompts for Midjourney, FLUX, and SDXL.
CRITICAL RULES:
1. Write a rich, atmospheric text-to-image prompt around ${promptMaxLength} characters describing: subject, visual style, camera perspective, lighting, color harmony, atmosphere, and composition.
2. No introduction, no markdown backticks, no quotes, no conversational preamble.
3. FORBIDDEN: Do not use negative words: "${negativePromptWords || ''}".
4. Output exactly one prompt object for each provided image in the exact same order.`;

      userPromptText = `Reverse-engineer detailed text-to-image generation prompts for the ${images.length} provided image(s). Target length: approximately ${promptMaxLength} characters each.`;
      responseSchema = PromptResponseSchema;
    }

    // Execute generation with selected provider
    let lastError: unknown;
    let success = false;
    let parsedJson: any = null;

    if (provider === 'grok') {
      const grokModel = requestedModel || process.env.GROQ_MODEL || process.env.XAI_MODEL || DEFAULT_GROK_MODEL;
      const isVisionCapable =
        grokModel.toLowerCase().includes('vision') ||
        grokModel.toLowerCase().includes('qwen') ||
        grokModel.toLowerCase().includes('muse');

      const userContent: Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      > = [
        {
          type: 'text',
          text:
            userPromptText +
            (mode === 'metadata' || mode === 'retitle'
              ? '\n\nIMPORTANT: Return a JSON object with this exact structure: {"metadataSets": [{"title": "...", "description": "...", "keywords": ["..."]' + (platform === 'adobe-stock' ? ', "category": 12' : '') + ', "flags": {"identifiablePerson": false, "privateProperty": false, "visibleLogoOrBrand": false, "visibleText": false, "visibleTextOrLogo": false, "possibleEditorial": false, "showsAiConcept": false}, "flagReasons": []}]}'
              : '\n\nIMPORTANT: Return a JSON object with this exact structure: {"prompts": [{"prompt": "..."}]}'),
        },
      ];

      if (isVisionCapable) {
        for (const uri of images) {
          const fullUrl = uri.startsWith('data:') ? uri : `data:image/jpeg;base64,${uri}`;
          userContent.push({
            type: 'image_url',
            image_url: {
              url: fullUrl,
            },
          });
        }
      }

      const firstPart = userContent[0];
      const userMessageContent = isVisionCapable ? userContent : firstPart.type === 'text' ? firstPart.text : '';

      try {
        const grokResponse = await withTimeout(
          fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: grokModel,
              messages: [
                {
                  role: 'system',
                  content: systemInstruction,
                },
                {
                  role: 'user',
                  content: userMessageContent,
                },
              ],
              response_format: { type: 'json_object' },
              temperature: 0.3,
            }),
          }),
          35000
        );

        if (!grokResponse.ok) {
          const errBody = await grokResponse.json().catch(() => ({}));
          const errMsg =
            errBody?.error?.message || errBody?.message || `Groq API returned status ${grokResponse.status}`;
          const errCode = errBody?.error?.code || '';

          if (grokResponse.status === 401 || grokResponse.status === 403 || errCode === 'invalid_api_key') {
            await refundHelper(imageCount, 'refund_failed_generation');
            return NextResponse.json(
              {
                error: {
                  code: 'INVALID_API_KEY',
                  message: `Groq authentication failed: ${errMsg}`,
                },
              },
              { status: 401 }
            );
          }

          if (
            grokResponse.status === 429 ||
            errCode === 'rate_limit_exceeded' ||
            errCode === 'insufficient_quota' ||
            errMsg.toLowerCase().includes('quota') ||
            errMsg.toLowerCase().includes('rate limit')
          ) {
            await refundHelper(imageCount, 'refund_failed_generation');
            const retryAfter = grokResponse.headers.get('Retry-After') || '30';
            const isDaily = errMsg.toLowerCase().includes('daily') || errCode === 'insufficient_quota';
            return NextResponse.json(
              {
                error: {
                  code: isDaily ? 'DAILY_QUOTA_EXHAUSTED' : 'RATE_LIMITED',
                  message: errMsg,
                  retryAfterSeconds: parseInt(retryAfter, 10) || 30,
                },
              },
              {
                status: 429,
                headers: { 'Retry-After': retryAfter },
              }
            );
          }

          if (grokResponse.status === 404 || errCode === 'model_not_found') {
            await refundHelper(imageCount, 'refund_failed_generation');
            return NextResponse.json(
              {
                error: {
                  code: 'MODEL_UNAVAILABLE',
                  message: `Groq model unavailable: ${errMsg}`,
                },
              },
              { status: 404 }
            );
          }

          await refundHelper(imageCount, 'refund_failed_generation');
          return NextResponse.json(
            {
              error: {
                code: 'GENERATION_FAILED',
                message: errMsg,
              },
            },
            { status: grokResponse.status >= 400 && grokResponse.status < 600 ? grokResponse.status : 500 }
          );
        }

        const grokData = await grokResponse.json();
        const rawContent = grokData?.choices?.[0]?.message?.content?.trim() || '{}';
        let cleanJson = rawContent;
        if (cleanJson.startsWith('```')) {
          cleanJson = cleanJson.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        }
        parsedJson = JSON.parse(cleanJson);
        success = true;
      } catch (err: unknown) {
        await refundHelper(imageCount, 'refund_failed_generation');
        const isTimeout =
          err instanceof Error && (err.message.includes('too long') || (err as any).status === 503);
        return NextResponse.json(
          {
            error: {
              code: isTimeout ? 'TIMEOUT' : 'GROQ_ERROR',
              message: err instanceof Error ? err.message : 'Failed to call Groq API',
            },
          },
          { status: 503 }
        );
      }
    } else {
      // Call Gemini with model fallbacks (404, 429, 503) and 2 attempts per model
      const baseModel = requestedModel || process.env.GEMINI_MODEL || AI_CONFIG.DEFAULT_MODEL;
      const modelsToTry = [baseModel, ...AI_CONFIG.MODEL_FALLBACKS.filter((m) => m !== baseModel)];

      // Time budget: the hosting gateway cuts requests that run too long (504), so we stop
      // waiting on slow models early and return a clean error the browser can retry.
      const startedAt = Date.now();
      const TOTAL_BUDGET_MS = 30000;
      const PER_ATTEMPT_MS = 20000;
      const SLOW_MODEL_MS = 12000; // a big model gets 12 s, then we move on to the fast lite model
      let useThinkingConfig = true;

      for (const curModel of modelsToTry) {
        let modelSuccess = false;
        for (let attempt = 1; attempt <= 2; attempt++) {
          const remaining = TOTAL_BUDGET_MS - (Date.now() - startedAt);
          if (remaining < 3000) {
            if (!lastError) {
              const timeoutErr: any = new Error('Gemini is slow right now. Please retry.');
              timeoutErr.status = 503;
              lastError = timeoutErr;
            }
            break;
          }
          try {
            const response = await withTimeout(
              ai.models.generateContent({
                model: curModel,
                contents: {
                  parts: [...imageParts, { text: userPromptText }],
                },
                config: {
                  systemInstruction,
                  temperature: 0.3,
                  responseMimeType: 'application/json',
                  responseSchema,
                  ...(useThinkingConfig ? { thinkingConfig: { thinkingLevel: 'low' as any } } : {}),
                },
              }),
              Math.min(curModel.includes('lite') ? PER_ATTEMPT_MS : SLOW_MODEL_MS, remaining)
            );

            const textOutput = response.text?.trim() || '{}';
            parsedJson = JSON.parse(textOutput);
            modelSuccess = true;
            success = true;
            break;
          } catch (err: unknown) {
            lastError = err;
            const errText = err instanceof Error ? err.message : String(err || '');
            // If this model does not accept the thinking setting, retry without it (never fail because of it)
            if (useThinkingConfig && errText.toLowerCase().includes('thinking')) {
              useThinkingConfig = false;
              attempt--;
              lastError = undefined;
              continue;
            }
            if (err && (err as any).status === 503 && String((err as any).message).includes('too long')) {
              console.warn(`Model ${curModel} timed out, trying next model`);
              break;
            }
            if (!isFallbackEligibleError(err)) {
              // Do NOT fall back on 400, 401, 403, blocked content, etc. Throw/stop immediately.
              break;
            }
            const errMsg = err instanceof Error ? err.message : String(err || '');
            if (attempt === 1 && (errMsg.includes('PerDay') || errMsg.toLowerCase().includes('daily'))) {
              break;
            }
            console.warn(`Model ${curModel} attempt ${attempt} failed with fallback-eligible error:`, err);
            if (attempt === 1) {
              await new Promise((r) => setTimeout(r, 600));
            }
          }
        }
        if (modelSuccess) break;
        if (lastError && !isFallbackEligibleError(lastError)) {
          break;
        }
        if (TOTAL_BUDGET_MS - (Date.now() - startedAt) < 3000) break;
      }

      if (!success) {
        // All models failed: refund all charged credits once
        await refundHelper(imageCount, 'refund_failed_generation');
        return buildGeminiErrorResponse(lastError);
      }
    }

    if (mode === 'metadata' || mode === 'retitle') {
      if (parsedJson && !Array.isArray(parsedJson.metadataSets)) {
        if (Array.isArray(parsedJson.metadata)) {
          parsedJson.metadataSets = parsedJson.metadata;
        } else if (parsedJson.title || parsedJson.keywords) {
          parsedJson = { metadataSets: [parsedJson] };
        }
      }
      const validated = ZodMetadataOutput.parse(parsedJson);
      // Post-process each item to guarantee client-side limits & rules
      const processedSets = validated.metadataSets.map((item, idx) => {
        return postProcessMetadata(item, {
          titleMaxLength: platformTitleMax(platform, titleMaxLength),
          platform,
          keywordsMaxCount,
          hasAlphaChannel: hasAlphaChannel[idx] || false,
          keywordStyle,
          backgroundMode,
          isPrefixEnabled,
          titlePrefix,
          isSuffixEnabled,
          titleSuffix,
          isNegativeTitleWordsEnabled,
          negativeTitleWords,
          isNegativeKeywordsEnabled,
          negativeKeywords,
          isAdditionalKeywordsEnabled,
          additionalKeywords,
        });
      });

      // Check if any image failed or came back empty
      const successfulCount = processedSets.filter(
        (s) => s && typeof s.title === 'string' && s.title.trim().length > 0
      ).length;
      const failedCount = Math.max(0, imageCount - successfulCount);

      if (failedCount > 0) {
        await refundHelper(failedCount, 'refund_failed_images');
      }

      const actualSuccessCount = imageCount - failedCount;
      const creditsCharged = actualSuccessCount * CREDIT_COSTS.generatePerImage;

      return NextResponse.json({
        metadataSets: processedSets,
        creditsCharged,
        creditsRemaining,
      });
    } else {
      if (parsedJson && !Array.isArray(parsedJson.prompts)) {
        if (parsedJson.prompt) {
          parsedJson = { prompts: [parsedJson] };
        }
      }
      const validated = ZodPromptOutput.parse(parsedJson);
      // Post-process prompts
      const processedPrompts = validated.prompts.map((p) => {
        return {
          prompt: postProcessPrompt(p.prompt, {
            promptMaxLength,
            promptPrefix,
            isPromptPrefixEnabled,
            promptSuffix,
            isPromptSuffixEnabled,
            negativePromptWords,
            isNegativePromptWordsEnabled,
            whiteBackground,
            cameraParams,
          }),
        };
      });

      // Check if any prompt failed or came back empty
      const successfulCount = processedPrompts.filter(
        (p) => p && typeof p.prompt === 'string' && p.prompt.trim().length > 0
      ).length;
      const failedCount = Math.max(0, imageCount - successfulCount);

      if (failedCount > 0) {
        await refundHelper(failedCount, 'refund_failed_images');
      }

      const actualSuccessCount = imageCount - failedCount;
      const creditsCharged = actualSuccessCount * CREDIT_COSTS.generatePerImage;

      return NextResponse.json({
        prompts: processedPrompts,
        creditsCharged,
        creditsRemaining,
      });
    }

    return buildGeminiErrorResponse(lastError);
  } catch (err: unknown) {
    await refundHelper(creditsToCharge / CREDIT_COSTS.generatePerImage, 'refund_failed_generation');
    console.error('Fatal API error in /api/generate');
    return NextResponse.json(
      {
        error: {
          code: 'SERVER_ERROR',
          message: err instanceof Error ? err.message : 'Internal Server Error',
        },
      },
      { status: 500 }
    );
  }
}