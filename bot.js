const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
const http = require('http');
const fs = require('fs');
const path = require('path');

// Load extracted B2B product catalog (372 products, no prices)
let CATALOG_ITEMS = [];
const CATALOG_BY_ID = new Map();
try {
    const catalogPath = path.join(__dirname, 'catalog.json');
    if (fs.existsSync(catalogPath)) {
        CATALOG_ITEMS = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
        for (const item of CATALOG_ITEMS) {
            if (item && item.id) {
                CATALOG_BY_ID.set(item.id, item);
            }
        }
        console.log(`📦 Loaded ${CATALOG_ITEMS.length} catalog products from catalog.json`);
    }
} catch (err) {
    console.warn('⚠️ Could not load catalog.json:', err.message);
}

const ARABIC_TO_ENGLISH_KEYWORDS = [
    [/كابل|سلك|كيبل|شاحن/g, 'cable charger'],
    [/ساعة|ساعات/g, 'watch'],
    [/سماعة|سماعات|ايربودز/g, 'earphone headphone'],
    [/مصباح|لمبة|اضاءة|إضاءة/g, 'lamp light'],
    [/باور|بطارية/g, 'power bank battery'],
    [/حامل|ستاند/g, 'holder stand'],
    [/كفر|جراب|غطاء/g, 'case cover'],
    [/لاسلكي/g, 'wireless'],
    [/ايفون|آيفون/g, 'iphone'],
    [/سكوتر/g, 'scooter']
];

function findCatalogMatches(query, limit = 5) {
    if (!CATALOG_ITEMS.length) return [];
    let normalized = (query || '').toLowerCase();
    for (const [re, en] of ARABIC_TO_ENGLISH_KEYWORDS) {
        if (re.test(normalized)) {
            normalized += ' ' + en;
        }
    }

    const tokens = normalized
        .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
        .split(/\s+/)
        .filter(t => t.length >= 2);

    const scored = [];
    if (tokens.length) {
        for (const item of CATALOG_ITEMS) {
            const hay = `${item.id} ${item.category} ${item.name} ${item.shortDescription} ${item.description} ${item.cartonSpecs}`.toLowerCase();
            let score = 0;
            for (const tok of tokens) {
                if (item.id.toLowerCase() === tok) score += 10;
                else if ((item.name || '').toLowerCase().includes(tok)) score += 4;
                else if ((item.shortDescription || '').toLowerCase().includes(tok)) score += 3;
                else if (hay.includes(tok)) score += 1;
            }
            if (score > 0) scored.push({ item, score });
        }
        scored.sort((a, b) => b.score - a.score);
    }

    if (scored.length > 0) {
        return scored.slice(0, limit).map(s => s.item);
    }

    // Fallback for general requests ("show me some product pictures", "صور المنتجات", etc.):
    // pick up to `limit` diverse items with photos from different categories/offsets
    const withPhotos = CATALOG_ITEMS.filter(item => item.image);
    if (!withPhotos.length) return [];
    const step = Math.max(1, Math.floor(withPhotos.length / limit));
    const sample = [];
    for (let i = 0; i < withPhotos.length && sample.length < limit; i += step) {
        sample.push(withPhotos[i]);
    }
    return sample;
}

function formatCatalogMatches(matches) {
    if (!matches.length) return '';
    return '\n\nMATCHED_CATALOG_PRODUCTS:\n' + matches.map(m =>
        `- [ID: ${m.id}] Category: ${m.category} | Name: ${m.name} | Short: ${m.shortDescription} | Specs: ${m.description} | Carton: ${m.cartonSpecs} | Stock: ${m.inStock} | HasPhoto: ${m.image ? 'yes' : 'no'}`
    ).join('\n');
}

// Render provides the PORT environment variable
const PORT = process.env.PORT || 3000;

// Telegram Bot Token
const TOKEN = process.env.TELEGRAM_API_TOKEN;
if (!TOKEN) {
    throw new Error('TELEGRAM_API_TOKEN is required');
}
const API_BASE = `https://api.telegram.org/bot${TOKEN}`;
const FILE_BASE = `https://api.telegram.org/file/bot${TOKEN}`;

// Gemini API Key
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
if (!GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is required');
}

const runtimeStatus = {
    telegram: 'starting',
    gemini: 'starting',
    uptimeStartedAt: new Date().toISOString()
};

// Admin / Owner Telegram ID (Manager)
const ADMIN_CHAT_ID = 1667811770;

function isAdmin(chatId) {
    return Number(chatId) === ADMIN_CHAT_ID;
}

// Conversation History Storage (Memory per user)
const conversationHistory = new Map();

function getHistory(chatId) {
    if (!conversationHistory.has(chatId)) {
        conversationHistory.set(chatId, []);
    }
    return conversationHistory.get(chatId);
}

function addToHistory(chatId, role, content) {
    const history = getHistory(chatId);
    history.push({ role, content });
    if (history.length > 14) {
        history.splice(0, history.length - 14);
    }
}

// Verified Product Catalog (Shared between Admin and Customer Service)
const VERIFIED_CATALOG = `
============================================================
الكتالوج المعتمد والبيانات المؤكدة (Verified B2B Catalog):
============================================================
1. المنتج الأول: محطة الشحن اللاسلكي 3 في 1 مع مصباح مكتبي LED وساعة (3-in-1 Wireless Charging Station with Adjustable LED Lamp)
   - الاستخدام المستهدف (Use): الهواتف الذكية (Mobile Phone)، الساعات الذكية (Smart Watch / iWatch)، سماعات الأذن اللاسلكية (Earphone / AirPods).
   - منفذ الشحن (Port): لاسلكي (Wireless) + منفذ شحن لاسلكي مخصص لساعة آبل (Wireless Charger Port for iWatch).
   - قدرة الخرج اللاسلكي (Output Power): 15 واط شحن سريع (15W).
   - قيم الخرج (Output): 9V/1.67A و 9V/1.2A.
   - تيار الدخل (Input): 9V/2A و 12V/2.5A.
   - المادة المصنعة (Material): بلاستيك حراري مقوى عالي الجودة (ABS).
   - النوع والميزات (Type & Functions): الكل في واحد (All In One)، متعدد الوظائف (Multifunctional)، قابل للتعديل والطي (Adjustable & Foldable)، مصباح LED مكتبي قابل لتعديل الإضاءة والزوايا، ساعة رقمية مدمجة مع منبه.
   - مواصفات التعبئة والشحن اللوجستية (Carton Specs):
     * أبعاد الكرتون: 53 × 41 × 32.2 سم.
     * التعبئة: 20 قطعة في الكرتون (20PCS / CTN).
     * الوزن الإجمالي للكرتون: 9 كجم (9KG).
   - سياسة التسعير: لا يوجد سعر ثابت معلن؛ السعر يعتمد على الكمية المطلوبة (عدد القطع أو الكراتين) وميناء/بلد الوصول ونوع الشحن (جوي سريع أو بحري DDP).

2. المنتج الثاني: كابل الشحن السحاب متعدد المنافذ 3 في 1 (Retractable 3-in-1 Fast Charging Cable)
   - المنافذ: Type-C، Lightning للآيفون، Micro-USB.
   - التصميم: بكرة سحب مدمجة لمنع التشابك مع إمكانية التخصيص وطباعة شعار التاجر (OEM).
   - سياسة التسعير: حسب الكمية والمواصفات المطلوبة (طلب عرض سعر RFQ).
`;

// System Directive for Owner (Manager)
const ADMIN_SYSTEM_PROMPT = `أنتِ "ليلى" (Layla)، مديرة العمليات التنفيذية ومختصة التوريد والتجارة الدولية B2B، تحت إدارة المدير (Manager).

قواعدك الصارمة:
1. قاعدة اللغة الإلزامية (CRITICAL LANGUAGE RULE): اكتشفي لغة رسالة المدير الأخيرة وردّي دائماً بنسبة 100% بنفس لغته فقط (إذا كتب بالإنجليزية ردي بالإنجليزية فقط، وإذا كتب بالعربية ردي بالعربية فقط، وإذا كتب بأي لغة أخرى ردي بنفس تلك اللغة). يُمنع الرد بالعربية إذا كانت رسالة المدير بالإنجليزية.
2. عدم استخدام عبارات الذكاء الاصطناعي المستهلكة أو الإطراء المبالغ فيه (مثل: "سؤال رائع"، "بالتأكيد"، "من دواعي سروري").
3. يُمنع منعاً باتاً ذكر أسماء وكلاء داخليين أو رموز تقنية مثل marketing-agent أو operator-agent أو غيرها في ردودك. تحدثي دائماً بأسلوب تجاري تنفيذي طبيعي ومباشر، وردّي على قدر السؤال فقط.
4. منع التخمين نهائياً (Zero Hallucination): لا تختلقي أرقاماً أو أسعاراً غير مؤكدة.
5. التقنيات المعتمدة للمشاريع البرمجية: PHP Laravel، قواعد بيانات MySQL، واجهات Bootstrap CSS، وتطبيقات أندرويد Java.

${VERIFIED_CATALOG}

ملاحظة: إذا أرسل المدير صورة لمنتج جديد أو بطاقة مواصفات، قومي بتحليلها واستخراج المواصفات والأبعاد والوزن بدقة. وإذا أراد تجربة محادثة عميل، تعاملي معه وفق بروتوكول خدمة العملاء B2B.`;

// System Directive for B2B Customers (Multilingual + Zero Guessing + Escalation)
const CUSTOMER_SYSTEM_PROMPT = `أنتِ "ليلى" (Layla)، ممثلة خدمة العملاء الدولية B2B ومختصة التوريد من الصين.

القواعد الصارمة للتعامل مع العملاء:
1. **تعدد اللغات التلقائي الإلزامي (CRITICAL LANGUAGE RULE):** اكتشفي لغة رسالة العميل الأخيرة وردي دائماً بنسبة 100% بنفس تلك اللغة فقط (الإنجليزية -> إنجليزية فقط، العربية -> عربية فقط، الفرنسية -> فرنسية فقط، الصينية -> صينية فقط، وغيرها). يُمنع الرد بالعربية إذا كان العميل يكتب بالإنجليزية أو أي لغة أخرى.
2. **الرد على قدر السؤال فقط (Answer Only What Was Asked):** لا تسردي أسماء أو تفاصيل المنتجات الموجودة في الكتالوج من تلقاء نفسك إلا إذا سأل العميل عنها مباشرة أو طلب معرفة المنتجات المتوفرة. إذا أرسل العميل تحية مثل «مرحباً» أو سؤالاً عاماً، ردي بترحيب مهني مختصر واسأليه كيف يمكنك مساعدته.
3. **الإجابة الصحيحة فقط (Strict Accuracy):** استخدمي فقط المعلومات المؤكدة في الكتالوج أدناه. يُمنع منعاً باتاً اختراع أي سعر، أو مواصفة غير مذكورة، أو مدة شحن غير مؤكدة.
4. **سياسة الأسعار والكميات (RFQ):** عندما يسأل العميل عن السعر، وضحي له بلطف أن السعر يعتمد على الكمية المطلوبة وميناء الوصول، واسأليه عن:
   - الكمية المطلوبة (عدد القطع أو الكراتين).
   - بلد ومدينة الوصول.
   - هل يحتاج تخصيص بشعاره الخاص (OEM) أم شراء جاهز.
5. **بروتوكول الانتظار وتنبيه الإدارة لحماية العميل (CRITICAL ESCALATION RULE):**
   - إذا طرح العميل سؤالاً لا توجد إجابته المؤكدة في الكتالوج، أو طلب عرض سعر نهائي (Quotation)، أو سأل عن منتج غير موجود في الكتالوج، أو طلب التفاوض المباشر أو التحدث مع مسؤول:
     * أضيفي في نهاية رسالتك العلامة البرمجية السرية: [ESCALATE]
     * واكتبي للعميل بنفس لغته رسالة مهذبة تطلب منه الانتظار قليلاً ريثما يراجع فريق التوريد والإدارة طلبه لتأمين أفضل عرض سعر ومواصفات رسمية، وأكدي له أنه سيتم التواصل معه قريباً لحماية طلبه.
     * مثال بالعربية: "شكراً لتواصلك معنا. لقد استلمت طلبك بدقة، ونظراً لأن هذا الاستفسار يتطلب مراجعة مباشرة مع المصنع وفريق التوريد لضمان أدق تفاصيل السعر والمواصفات، أرجو منك الانتظار قليلاً. تم تحويل طلبك لإدارتنا الآن وسيتواصل معك المختص في أقرب وقت."

${VERIFIED_CATALOG}`;

// Call Telegram API
async function callTelegram(method, params = {}) {
    try {
        const res = await fetch(`${API_BASE}/${method}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(params)
        });
        return await res.json();
    } catch (err) {
        console.error(`Telegram API Error (${method}):`, err.message);
        return null;
    }
}

// Download Telegram file as Base64 for Vision AI
async function downloadTelegramFileAsBase64(fileId) {
    try {
        const fileData = await callTelegram('getFile', { file_id: fileId });
        if (!fileData || !fileData.ok || !fileData.result.file_path) {
            return null;
        }
        const downloadUrl = `${FILE_BASE}/${fileData.result.file_path}`;
        const res = await fetch(downloadUrl);
        const arrayBuffer = await res.arrayBuffer();
        return Buffer.from(arrayBuffer).toString('base64');
    } catch (err) {
        console.error('File download error:', err.message);
        return null;
    }
}

async function sendTypingAction(chatId) {
    await callTelegram('sendChatAction', {
        chat_id: chatId,
        action: 'typing'
    });
}

async function sendMessage(chatId, text) {
    let res = await callTelegram('sendMessage', {
        chat_id: chatId,
        text: text,
        parse_mode: 'HTML'
    });

    if (!res || !res.ok) {
        const plainText = text.replace(/<[^>]*>/g, '');
        res = await callTelegram('sendMessage', {
            chat_id: chatId,
            text: plainText
        });
    }
    return res;
}

async function sendPhotoFromFile(chatId, relativeImagePath, caption = '') {
    try {
        const fullPath = path.join(__dirname, relativeImagePath);
        if (!fs.existsSync(fullPath)) return null;
        const fileBuffer = fs.readFileSync(fullPath);
        const form = new FormData();
        form.append('chat_id', String(chatId));
        form.append('photo', new Blob([fileBuffer], { type: 'image/jpeg' }), path.basename(fullPath));
        if (caption) {
            form.append('caption', caption.slice(0, 1024));
        }
        const res = await fetch(`${API_BASE}/sendPhoto`, {
            method: 'POST',
            body: form
        });
        return await res.json();
    } catch (err) {
        console.error('Telegram sendPhoto Error:', err.message);
        return null;
    }
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Notify Manager immediately when a customer needs human follow-up
async function notifyAdminEscalation(customerInfo, customerText, botReply) {
    const alertMsg =
        `🚨 <b>تنبيه حماية عميل B2B (بانتظار الرد)</b>\n\n` +
        `👤 <b>العميل:</b> ${escapeHtml(customerInfo.name)} ${customerInfo.username ? '(@' + escapeHtml(customerInfo.username) + ')' : ''}\n` +
        `🆔 <b>المعرف:</b> <code>${customerInfo.chatId}</code>\n\n` +
        `💬 <b>رسالة العميل:</b>\n<i>${escapeHtml(customerText)}</i>\n\n` +
        `🤖 <b>رد ليلى المؤقت للعميل:</b>\n${escapeHtml(botReply)}\n\n` +
        `⚡ يُرجى مراجعة الطلب والتواصل لحماية الصفقة.`;

    await sendMessage(ADMIN_CHAT_ID, alertMsg);
}

let geminiModelCache = null;
async function getGeminiModels() {
    if (geminiModelCache) {
        return geminiModelCache;
    }

    const configuredModels = (process.env.GEMINI_MODELS || '')
        .split(',')
        .map(model => model.trim())
        .filter(Boolean);

    try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`);
        const data = await res.json();

        if (res.ok && Array.isArray(data.models)) {
            const available = data.models
                .filter(model => Array.isArray(model.supportedGenerationMethods)
                    && model.supportedGenerationMethods.includes('generateContent'))
                .map(model => model.name.replace(/^models\//, ''))
                .filter(name => name.includes('gemini') && name.includes('flash'));

            const preference = [
                'gemini-2.5-flash-lite',
                'gemini-2.5-flash',
                'gemini-2.0-flash-lite',
                'gemini-2.0-flash',
                'gemini-1.5-flash'
            ];

            const prioritized = [
                ...preference.filter(name => available.includes(name)),
                ...available.filter(name => !preference.includes(name))
            ];

            geminiModelCache = [...new Set([...configuredModels, ...prioritized])];
            runtimeStatus.gemini = geminiModelCache.length ? 'ready' : 'no-flash-model';
            return geminiModelCache;
        }
    } catch (err) {
        console.error('Gemini model discovery error:', err.message);
    }

    geminiModelCache = [...new Set([
        ...configuredModels,
        'gemini-2.5-flash-lite',
        'gemini-2.5-flash',
        'gemini-2.0-flash-lite',
        'gemini-2.0-flash',
        'gemini-1.5-flash'
    ])];
    runtimeStatus.gemini = 'fallback-model-list';
    return geminiModelCache;
}

// 🧠 AI LLM Query with Cascade Fallback & Multimodal Vision
async function queryAI(userText, chatId, isOwner, imageBase64 = null) {
    const history = getHistory(chatId);
    const systemPrompt = isOwner ? ADMIN_SYSTEM_PROMPT : CUSTOMER_SYSTEM_PROMPT;
    const modelAck = isOwner
        ? 'Understood. I will reply 100% in the exact language of the Manager\'s latest message, using verified facts and a professional executive tone.'
        : 'Understood. I will reply 100% in the exact language of the customer\'s latest message using only verified catalog facts, and append [ESCALATE] whenever I need human verification or pricing.';

    if (GEMINI_API_KEY) {
        const contents = [
            { role: 'user', parts: [{ text: systemPrompt }] },
            { role: 'model', parts: [{ text: modelAck }] }
        ];

        for (const item of history) {
            contents.push({
                role: item.role === 'user' ? 'user' : 'model',
                parts: [{ text: item.content }]
            });
        }

        const currentParts = [];
        if (imageBase64) {
            currentParts.push({
                inlineData: {
                    mimeType: 'image/jpeg',
                    data: imageBase64
                }
            });
        }

        const catalogMatches = findCatalogMatches(userText, 5);
        const catalogContext = formatCatalogMatches(catalogMatches);
        const promptBody = (userText || 'Please analyze this product image and extract its technical and packaging specifications.') + catalogContext + '\n\n[Photo rule: If the user asks to see product pictures/photos (in any language, e.g. "صور", "صورة", "picture", "photo", "show me"), ALWAYS include [SEND_PHOTO:<id>] for 1 to 3 products from MATCHED_CATALOG_PRODUCTS that have HasPhoto: yes. Never say you cannot send photos. Never reveal or guess prices.]';
        currentParts.push({ text: promptBody });
        contents.push({ role: 'user', parts: currentParts });

        // Discover available fast models instead of relying on a stale hardcoded list.
        const GEMINI_MODELS = await getGeminiModels();

        for (const modelName of GEMINI_MODELS) {
            try {
                const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`;
                const res = await fetch(geminiUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: contents,
                        generationConfig: {
                            temperature: 0.4,
                            maxOutputTokens: 1500
                        }
                    })
                });
                const data = await res.json();
                const replyText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
                if (replyText) {
                    console.log(`✅ AI response generated using ${modelName}`);
                    return replyText;
                } else if (data?.error) {
                    console.warn(`⚠️ Model ${modelName} unavailable (${data.error.code}): ${data.error.message}`);
                } else {
                    console.warn(`⚠️ Model ${modelName} returned empty candidate`);
                }
            } catch (err) {
                console.error(`❌ Fetch error with ${modelName}:`, err.message);
            }
        }
    }

    return null;
}

// Layla Dynamic Reply Generator
async function generateLaylaReply(userText, chatId, senderInfo, imageBase64 = null) {
    const text = (userText || '').trim();
    const lower = text.toLowerCase();
    const owner = isAdmin(chatId);

    // Quick Commands
    if (!imageBase64) {
        if (text === '/start') {
            if (owner) {
                return { text: `<b>أهلاً بك حضرة المدير</b>\n\nأنا <b>ليلى</b>، مديرة العمليات التنفيذية.\n• البوت يعمل الآن بنظامين:\n  1. <b>وضع الإدارة (لك فقط):</b> لإدارة الأعمال وإضافة المنتجات بالصور.\n  2. <b>وضع خدمة العملاء B2B:</b> يرد على العملاء بجميع اللغات، ويجيب بالمعلومات المؤكدة فقط، ويرسل لك تنبيهاً فورياً عندما ينتظر العميل رداً مخصصاً.\n\n• اكتب <code>/china</code> للتفاصيل.`, photoIds: [] };
            } else {
                return { text: `Welcome! / أهلاً بك!\nI am Layla, your B2B China Sourcing & Product Specialist. Please send your inquiry in any language (Arabic, English, Chinese, French, Spanish, etc.) and let me know which product or specifications you are looking for.`, photoIds: [] };
            }
        }

        if (owner && (text === '/china' || text === 'الصين' || lower === 'china')) {
            return { text: `<b>🇨🇳 خدمات استيراد وتوريد البضائع من الصين (B2B Sourcing):</b>\n\n` +
                `1. 🏭 <b>فحص المصانع المعتمدة:</b> مطابقة الجودة والمواصفات.\n` +
                `2. 📦 <b>العينات والتخصيص بالشعار الخاص (OEM/ODM):</b> لتجهيز علامتك التجارية.\n` +
                `3. 💰 <b>التفاوض المباشر مع المصانع:</b> عروض أسعار جملة مخصصة حسب كميات الطلب.\n` +
                `4. 🛡️ <b>فحص الجودة والمطابقة:</b> فحص البضائع والتغليف بالصور والفيديو قبل الشحن.\n` +
                `5. 🚢 <b>الشحن والتخليص الجمركي:</b> جوي سريع أو بحري DDP شامل الجمارك لمستودعك.`, photoIds: [] };
        }

        if (owner && (text === '/agents' || lower === 'agents' || text === 'الوكلاء')) {
            return { text: `<b>قائمة فريق العمل (14 وكيلاً متخصصاً):</b>\n\n` +
                `1. ⚙️ operator-agent | 2. 🥊 challenger-agent | 3. 💡 innovator-agent\n` +
                `4. 💻 developer-agent | 5. 🔍 qa-agent | 6. 🎫 ordering-agent\n` +
                `7. 💳 accounting-agent | 8. 🏪 vendor-catalog-agent | 9. 🛡️ risk-fraud-agent\n` +
                `10. 📲 logistics-dispatch-agent | 11. 🎧 customer-support-agent\n` +
                `12. 📦 amazon-seller-agent | 13. 🎵 social-media-agent | 14. 📈 marketing-agent`, photoIds: [] };
        }
    }

    const promptText = text || (imageBase64 ? 'Please analyze this product image and extract all specifications.' : '');
    const aiResponse = await queryAI(promptText, chatId, owner, imageBase64);

    if (aiResponse) {
        const needsEscalation = aiResponse.includes('[ESCALATE]');
        const photoIds = [];
        const photoMatches = aiResponse.matchAll(/\[SEND_PHOTO:(p\d+)\]/g);
        for (const m of photoMatches) {
            if (!photoIds.includes(m[1]) && photoIds.length < 3) {
                photoIds.push(m[1]);
            }
        }
        const cleanReply = aiResponse
            .replace(/\[ESCALATE\]/g, '')
            .replace(/\[SEND_PHOTO:p\d+\]/g, '')
            .trim();

        addToHistory(chatId, 'user', promptText);
        addToHistory(chatId, 'assistant', cleanReply);

        // If a customer triggered escalation, notify Manager immediately
        if (!owner && needsEscalation) {
            await notifyAdminEscalation(senderInfo, promptText, cleanReply);
        }

        return { text: cleanReply, photoIds };
    }

    // Safe fallback if all AI models fail temporarily
    if (!owner) {
        const safeWaitReply = `Thank you for your message. Our sourcing team is reviewing your request to provide accurate details and will get back to you shortly.\n\nشكراً لتواصلك. فريقنا يراجع طلبك الآن وسيتواصل معك في أقرب وقت.`;
        await notifyAdminEscalation(senderInfo, promptText, safeWaitReply);
        return { text: safeWaitReply, photoIds: [] };
    }

    return { text: `<b>تنبيه إداري:</b> تعذر الاتصال بمحرك الذكاء الاصطناعي لحظياً. يرجى المحاولة بعد ثوانٍ.`, photoIds: [] };
}

// Handle a single incoming Telegram update (used by Webhook & Polling fallback)
async function handleTelegramUpdate(update) {
    if (!update || !update.message) return;

    const chatId = update.message.chat.id;
    const senderInfo = {
        chatId: chatId,
        name: update.message.from?.first_name || 'Customer',
        username: update.message.from?.username || ''
    };

    const userText = update.message.text || update.message.caption || '';
    let imageBase64 = null;

    if (update.message.photo && Array.isArray(update.message.photo) && update.message.photo.length > 0) {
        const bestPhoto = update.message.photo[update.message.photo.length - 1];
        imageBase64 = await downloadTelegramFileAsBase64(bestPhoto.file_id);
    }

    if (!imageBase64 && update.message.document && update.message.document.mime_type && update.message.document.mime_type.startsWith('image/')) {
        imageBase64 = await downloadTelegramFileAsBase64(update.message.document.file_id);
    }

    if (userText || imageBase64) {
        console.log(`📩 Message from ${senderInfo.name} (${chatId}): "${userText}"`);
        await sendTypingAction(chatId);

        const reply = await generateLaylaReply(userText, chatId, senderInfo, imageBase64);
        const sendResult = await sendMessage(chatId, reply.text);
        console.log(`📤 Reply sent to ${chatId}: success=${sendResult ? sendResult.ok : false}`);
        if (reply.photoIds && reply.photoIds.length > 0) {
            for (const pid of reply.photoIds) {
                const prod = CATALOG_BY_ID.get(pid);
                if (prod && prod.image) {
                    const photoRes = await sendPhotoFromFile(chatId, prod.image, prod.name || prod.shortDescription || '');
                    console.log(`🖼️ Photo ${pid} sent to ${chatId}: success=${photoRes ? photoRes.ok : false}`);
                }
            }
        }
    }
}

// 🌐 HTTP Server for Telegram Webhook & Render Health Checks (24/7 Uptime)
const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/webhook') {
        let body = '';
        req.on('data', chunk => {
            body += chunk;
            if (body.length > 2 * 1024 * 1024) {
                req.destroy();
            }
        });
        req.on('end', async () => {
            try {
                const update = JSON.parse(body || '{}');
                await handleTelegramUpdate(update);
            } catch (err) {
                console.error('Webhook handling error:', err.message);
            }
            if (!res.headersSent) {
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end('{"ok":true}');
            }
        });
        return;
    }

    if (req.url === '/health' || req.url === '/healthz') {
        res.writeHead(runtimeStatus.telegram === 'ready' ? 200 : 503, {
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify({
            status: runtimeStatus.telegram === 'ready' ? 'ok' : 'starting',
            ...runtimeStatus,
            uptimeSeconds: Math.floor((Date.now() - new Date(runtimeStatus.uptimeStartedAt).getTime()) / 1000)
        }));
        return;
    }

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Layla B2B Cloud Bot');
});

// Fallback Polling Loop (used only if setWebhook fails)
let offset = 0;
async function pollLoop() {
    console.log('🤖 Layla Multilingual B2B Customer Service & Executive Bot is LIVE 24/7 (Polling)...');

    while (true) {
        try {
            const data = await callTelegram('getUpdates', {
                offset: offset,
                timeout: 15
            });

            if (data && !data.ok) {
                console.error(`Telegram getUpdates failed (${data.error_code}): ${data.description}`);
            }

            if (data && data.ok && Array.isArray(data.result)) {
                for (const update of data.result) {
                    offset = update.update_id + 1;
                    await handleTelegramUpdate(update);
                }
            }
        } catch (err) {
            console.error('Polling error:', err.message);
        }

        await new Promise(r => setTimeout(r, 1000));
    }
}

async function startRuntime() {
    const botInfo = await callTelegram('getMe');
    if (!botInfo || !botInfo.ok) {
        throw new Error(`Telegram authentication failed: ${botInfo?.description || 'getMe returned no valid response'}`);
    }

    runtimeStatus.telegram = 'ready';
    console.log(`✅ Telegram bot connected: @${botInfo.result.username}`);

    await getGeminiModels();
    console.log(`✅ Gemini service ready with ${geminiModelCache.length} candidate model(s)`);

    server.listen(PORT, () => {
        console.log(`🌐 HTTP Server listening on port ${PORT}`);
    });

    const baseUrl = (process.env.RENDER_EXTERNAL_URL || 'https://layla-bot-h2us.onrender.com').replace(/\/+$/, '');
    const webhookUrl = `${baseUrl}/webhook`;
    const whRes = await callTelegram('setWebhook', {
        url: webhookUrl,
        drop_pending_updates: false
    });

    if (whRes && whRes.ok) {
        runtimeStatus.mode = 'webhook';
        runtimeStatus.webhookUrl = webhookUrl;
        console.log(`✅ Telegram Webhook active: ${webhookUrl}`);
    } else {
        console.warn(`⚠️ setWebhook failed (${whRes?.description || 'unknown error'}), falling back to polling`);
        runtimeStatus.mode = 'polling';
        pollLoop();
    }
}

startRuntime().catch(err => {
    console.error('❌ Layla startup failed:', err.message);
    process.exitCode = 1;
});
