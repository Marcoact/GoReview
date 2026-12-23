/**
 * Netlify Serverless Function: Webhook / Callback Automático Multibanco (Ifthenpay / Eupago)
 * Quando o cliente paga a referência de 35€, o gateway chama este endpoint:
 *   GET /api/multibanco-webhook?chave=[ANTI_PHISHING_KEY]&referencia=[REF]&valor=[VALOR]&entidade=[ENT]&id=[ORDER_ID]
 * O endpoint extrai o NIF do orderId (`GR-<NIF>-...`) e marca automaticamente o estabelecimento
 * como Ativo / Pago (+30 dias) no Supabase, sem intervenção manual.
 */

const https = require('https');
const { getCorsHeaders, timingSafeEqualStr } = require('./_utils/security');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://oiwfilizuyirpyrjawgy.supabase.co';
const SUPABASE_KEY =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9pd2ZpbGl6dXlpcnB5cmphd2d5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMwMzY0MTcsImV4cCI6MjEwODYxMjQxN30.buOW1OnK-gTr-1yJPLbe2cwgbe91dAYh4t-UbDGF4n4';

function supabasePatchClientByNif(nif, updatePayload) {
    return new Promise((resolve, reject) => {
        const url = new URL(SUPABASE_URL);
        const bodyStr = JSON.stringify(updatePayload);
        const req = https.request(
            {
                hostname: url.hostname,
                path: `/rest/v1/clients?nif=eq.${encodeURIComponent(nif)}`,
                method: 'PATCH',
                headers: {
                    apikey: SUPABASE_KEY,
                    Authorization: `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': 'application/json',
                    Prefer: 'return=representation',
                    'Content-Length': Buffer.byteLength(bodyStr)
                }
            },
            (res) => {
                let raw = '';
                res.on('data', (c) => (raw += c));
                res.on('end', () => {
                    try {
                        resolve({ status: res.statusCode, data: raw ? JSON.parse(raw) : null });
                    } catch (_) {
                        resolve({ status: res.statusCode, data: raw });
                    }
                });
            }
        );
        req.on('error', reject);
        req.setTimeout(8000, () => {
            req.destroy();
            reject(new Error('Timeout ao atualizar cliente no Supabase.'));
        });
        req.write(bodyStr);
        req.end();
    });
}

exports.handler = async (event) => {
    const corsHeaders = {
        ...getCorsHeaders(event),
        'Content-Type': 'application/json'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 204, headers: corsHeaders };
    }

    try {
        const query = event.queryStringParameters || {};
        let body = {};
        if (event.body) {
            try {
                body = JSON.parse(event.body);
            } catch (_) {
                body = {};
            }
        }

        // 1. Validar chave anti-phishing em modo fail-closed (obrigatória no servidor)
        const expectedKey = (process.env.IFTHENPAY_ANTI_PHISHING_KEY || '').trim();
        if (!expectedKey) {
            return {
                statusCode: 503,
                headers: corsHeaders,
                body: JSON.stringify({
                    error: 'Webhook Multibanco desativado: configure IFTHENPAY_ANTI_PHISHING_KEY nas variáveis de ambiente.'
                })
            };
        }

        const providedKey = String(query.chave || query.key || body.chave || body.key || '').trim();
        if (!timingSafeEqualStr(providedKey, expectedKey)) {
            return {
                statusCode: 403,
                headers: corsHeaders,
                body: JSON.stringify({ error: 'Chave anti-phishing inválida.' })
            };
        }

        // 2. Extrair NIF a partir do orderId (ex: "GR-509123456-12345") ou parâmetro direto `nif`
        const orderId = String(query.id || query.orderId || body.orderId || body.id || '').trim();
        const directNif = String(query.nif || body.nif || '').replace(/\D/g, '');
        const match = orderId.match(/GR-(\d{9})/i);
        const nif = directNif.length === 9 ? directNif : match ? match[1] : '';

        if (!nif) {
            return {
                statusCode: 400,
                headers: corsHeaders,
                body: JSON.stringify({ error: 'Não foi possível identificar o NIF do estabelecimento no callback.' })
            };
        }

        // 3. Atualizar subscrição do estabelecimento (+30 dias a partir de hoje)
        const now = new Date();
        const nextDue = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        const updateRes = await supabasePatchClientByNif(nif, {
            status: 'active',
            active: true,
            last_paid_at: now.toISOString(),
            subscription_ends_at: nextDue.toISOString()
        });

        if (updateRes.status >= 400) {
            return {
                statusCode: 500,
                headers: corsHeaders,
                body: JSON.stringify({ error: 'Falha ao atualizar estado de pagamento no Supabase.', details: updateRes.data })
            };
        }

        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({
                success: true,
                nif,
                orderId,
                paidAt: now.toISOString(),
                subscriptionEndsAt: nextDue.toISOString(),
                message: `Pagamento confirmado automaticamente para NIF ${nif}. Conta renovada por +30 dias.`
            })
        };
    } catch (err) {
        console.error('[MB Webhook] Erro:', err);
        return {
            statusCode: 500,
            headers: corsHeaders,
            body: JSON.stringify({ error: err.message || 'Erro interno no webhook Multibanco.' })
        };
    }
};
