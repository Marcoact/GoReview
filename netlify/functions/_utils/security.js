/**
 * @fileoverview Utilitários Partilhados de Cibersegurança (netlify/functions/_utils/security.js)
 * Proteção contra HTML Injection, SMTP Header Injection, CORS permissivo e ataques de timing.
 */

const crypto = require('crypto');

const DEFAULT_ALLOWED_ORIGINS = [
    'https://goreview-review.netlify.app',
    'http://localhost:3001',
    'http://127.0.0.1:3001',
    'http://localhost:5500',
    'http://127.0.0.1:5500'
];

/**
 * Escapa caracteres HTML especiais para prevenir HTML Injection / XSS em e-mails e documentos.
 * @param {*} value
 * @returns {string}
 */
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Remove quebras de linha (\r, \n) e caracteres de controlo de cabeçalhos SMTP/HTTP.
 * @param {*} value
 * @returns {string}
 */
function sanitizeHeaderValue(value) {
    return String(value ?? '')
        .replace(/[\r\n\u0000-\u001F\u007F]/g, ' ')
        .trim();
}

/**
 * Valida estritamente um endereço de e-mail (sem quebras de linha nem caracteres perigosos SMTP).
 * @param {*} value
 * @returns {boolean}
 */
function isValidEmail(value) {
    const email = String(value ?? '').trim();
    if (!email || email.length > 254 || /[\r\n\s<>]/.test(email)) {
        return false;
    }
    return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(email);
}

/**
 * Sanitiza um nome de ficheiro de anexo MIME (remove aspas, barras e caracteres de controlo).
 * @param {*} value
 * @param {string} [fallback='documento.pdf']
 * @returns {string}
 */
function sanitizeFilename(value, fallback = 'documento.pdf') {
    const clean = String(value ?? '')
        .replace(/[\r\n"/\\<>:*?|]/g, '')
        .replace(/[^\w.\-]/g, '-')
        .trim()
        .slice(0, 120);
    return clean || fallback;
}

/**
 * Calcula cabeçalhos CORS restritos a origens autorizadas (evita Access-Control-Allow-Origin: *).
 * @param {Object|string|null} [eventOrOrigin] - Evento Netlify ou string do header Origin.
 * @returns {Record<string, string>}
 */
function getCorsHeaders(eventOrOrigin) {
    const allowed = new Set(DEFAULT_ALLOWED_ORIGINS);
    if (process.env.ALLOWED_ORIGIN) {
        process.env.ALLOWED_ORIGIN.split(',')
            .map((o) => o.trim())
            .filter(Boolean)
            .forEach((o) => allowed.add(o));
    }

    let requestOrigin = '';
    if (typeof eventOrOrigin === 'string') {
        requestOrigin = eventOrOrigin.trim();
    } else if (eventOrOrigin && eventOrOrigin.headers) {
        requestOrigin = String(eventOrOrigin.headers.origin || eventOrOrigin.headers.Origin || '').trim();
    }

    const allowOrigin = allowed.has(requestOrigin) ? requestOrigin : DEFAULT_ALLOWED_ORIGINS[0];

    return {
        'Access-Control-Allow-Origin': allowOrigin,
        'Vary': 'Origin',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin'
    };
}

/**
 * Comparação em tempo constante (proteção contra timing attacks em chaves e tokens).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqualStr(a, b) {
    const bufA = Buffer.from(String(a ?? ''), 'utf8');
    const bufB = Buffer.from(String(b ?? ''), 'utf8');
    if (bufA.length !== bufB.length || bufA.length === 0) {
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
    escapeHtml,
    sanitizeHeaderValue,
    isValidEmail,
    sanitizeFilename,
    getCorsHeaders,
    timingSafeEqualStr
};
