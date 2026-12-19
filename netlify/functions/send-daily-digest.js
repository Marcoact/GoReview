/**
 * Netlify Serverless Function (Scheduled + HTTP): Resumo Diário Consolidado de Críticas Negativas
 * - Corre automaticamente todos os dias às 22:00 UTC (Netlify Scheduled Functions)
 * - Ou pode ser acionada manualmente via POST /api/send-daily-digest
 */

const https = require('https');
const { GMAIL_USER, sendGmailSmtp } = require('./_utils/smtp');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://oiwfilizuyirpyrjawgy.supabase.co';
const SUPABASE_KEY =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9pd2ZpbGl6dXlpcnB5cmphd2d5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMwMzY0MTcsImV4cCI6MjEwODYxMjQxN30.buOW1OnK-gTr-1yJPLbe2cwgbe91dAYh4t-UbDGF4n4';

function buildActionLinks(businessName, customerContact) {
    const contact = String(customerContact || '').trim();
    const digits = contact.replace(/\D/g, '');
    const isEmail = contact.includes('@') && contact.includes('.');

    let waUrl = null;
    let telUrl = null;
    let smsUrl = null;
    let mailtoUrl = null;

    if (digits.length >= 9) {
        const cleanPhone = digits.length === 9 ? `351${digits}` : digits;
        const msg = `Olá! Somos da gerência do ${businessName}. Lemos o seu comentário de hoje e gostaríamos de pedir desculpa pelo sucedido. Como podemos compensar a sua experiência connosco?`;
        waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`;
        telUrl = `tel:+${cleanPhone}`;
        smsUrl = `sms:+${cleanPhone}?body=${encodeURIComponent(msg)}`;
    } else if (isEmail) {
        const mailSubject = `Seguimento da sua visita ao ${businessName}`;
        const mailBody = `Olá,\n\nSomos da gerência do ${businessName}. Agradecemos o seu feedback e lamentamos que a sua experiência não tenha sido positiva.\n\nCom os melhores cumprimentos,\nA Gerência`;
        mailtoUrl = `mailto:${contact}?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`;
    }

    return { waUrl, telUrl, smsUrl, mailtoUrl };
}

function buildDigestEmail({ businessName, complaints }) {
    const dateStr = new Date().toLocaleDateString('pt-PT');
    const count = complaints.length;
    const subject = `📋 Resumo Diário GoReview: ${count} ${count === 1 ? 'crítica privada' : 'críticas privadas'} (${dateStr}) — ${businessName}`;

    let textBody = `RESUMO DIÁRIO DE CRÍTICAS PRIVADAS — ${businessName} (${dateStr})\n`;
    textBody += `======================================================================\n`;
    textBody += `Total de críticas acumuladas hoje: ${count}\n\n`;

    const cardsHtml = complaints.map((item, idx) => {
        const rating = Number(item.rating) || 1;
        const starsText = '★'.repeat(rating) + '☆'.repeat(5 - rating);
        const comment = (item.comment || 'Sem comentário escrito.').trim();
        const contact = (item.customerContact || item.contact_info || '').trim();
        const timeStr = item.createdAt
            ? new Date(item.createdAt).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })
            : '';

        const { waUrl, telUrl, smsUrl, mailtoUrl } = buildActionLinks(businessName, contact);

        textBody += `#${idx + 1} [${rating}★ ${timeStr ? `às ${timeStr}` : ''}]\n`;
        textBody += `Comentário: "${comment}"\n`;
        textBody += `Contacto: ${contact || 'Não indicado'}\n`;
        if (telUrl) textBody += `Ligar: ${telUrl}\n`;
        if (waUrl) textBody += `WhatsApp: ${waUrl}\n`;
        if (mailtoUrl) textBody += `E-mail: ${mailtoUrl}\n`;
        textBody += `----------------------------------------------------------------------\n`;

        return `
        <div style="background-color: #ffffff; border: 1px solid #fecdd3; border-left: 4px solid #e11d48; border-radius: 12px; padding: 16px; margin-bottom: 14px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                <span style="font-size: 14px; font-weight: 800; color: #9f1239;">#${idx + 1} • ${starsText} (${rating}★)</span>
                ${timeStr ? `<span style="font-size: 11px; color: #64748b; font-weight: 600;">🕒 ${timeStr}</span>` : ''}
            </div>
            <p style="font-size: 14px; color: #1e293b; line-height: 1.5; margin: 8px 0; font-style: italic;">"${comment}"</p>
            <p style="font-size: 12px; color: #475569; margin: 8px 0 10px 0;">
                <strong>Contacto:</strong> ${contact || '<span style="color:#94a3b8;">Sem contacto facultado</span>'}
            </p>
            ${(telUrl || waUrl || smsUrl || mailtoUrl) ? `
            <div style="padding-top: 8px; border-top: 1px solid #f1f5f9;">
                ${telUrl ? `<a href="${telUrl}" style="display: inline-block; background-color: #0f172a; color: #ffffff; font-size: 12px; font-weight: 700; text-decoration: none; padding: 7px 12px; border-radius: 8px; margin-right: 6px; margin-bottom: 4px;">📞 Ligar</a>` : ''}
                ${waUrl ? `<a href="${waUrl}" target="_blank" style="display: inline-block; background-color: #25D366; color: #ffffff; font-size: 12px; font-weight: 700; text-decoration: none; padding: 7px 12px; border-radius: 8px; margin-right: 6px; margin-bottom: 4px;">💬 WhatsApp</a>` : ''}
                ${smsUrl ? `<a href="${smsUrl}" style="display: inline-block; background-color: #f8fafc; color: #334155; border: 1px solid #cbd5e1; font-size: 12px; font-weight: 600; text-decoration: none; padding: 6px 11px; border-radius: 8px; margin-right: 6px; margin-bottom: 4px;">📱 SMS</a>` : ''}
                ${mailtoUrl ? `<a href="${mailtoUrl}" style="display: inline-block; background-color: #4f46e5; color: #ffffff; font-size: 12px; font-weight: 700; text-decoration: none; padding: 7px 12px; border-radius: 8px; margin-bottom: 4px;">✉️ Responder E-mail</a>` : ''}
            </div>
            ` : ''}
        </div>
        `;
    }).join('');

    const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 620px; margin: 0 auto; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
        <div style="background-color: #0f172a; padding: 24px; text-align: center; border-bottom: 3px solid #f59e0b;">
            <span style="display: inline-block; background-color: #fef3c7; color: #92400e; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; padding: 4px 12px; border-radius: 9999px; margin-bottom: 8px;">📋 Resumo Diário Consolidado</span>
            <h1 style="color: #ffffff; font-size: 20px; font-weight: 700; margin: 0;">Críticas Privadas de Hoje (${dateStr})</h1>
            <p style="color: #94a3b8; font-size: 13px; margin: 6px 0 0 0;">${businessName} • ${count} ${count === 1 ? 'registo retido' : 'registos retidos'}</p>
        </div>
        <div style="padding: 20px;">
            <p style="font-size: 13px; color: #475569; margin-top: 0; margin-bottom: 16px;">
                Para evitar interrupções durante o serviço, acumulámos todas as críticas privadas de hoje num único resumo de fim de dia:
            </p>
            ${cardsHtml}
            <div style="background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; font-size: 11px; color: #64748b; line-height: 1.5;">
                🛡️ <strong>Proteção Ativa:</strong> Nenhuma destas avaliações foi publicada no Google. Utilize os botões acima para contactar rapidamente os clientes.
            </div>
        </div>
        <div style="background-color: #ffffff; padding: 12px 24px; text-align: center; border-top: 1px solid #e2e8f0; font-size: 11px; color: #94a3b8;">
            GoReview — Resumo Diário Automático
        </div>
    </div>
    `;

    return { subject, textBody, htmlBody };
}

function supabaseRequest(path, method = 'GET', bodyObj = null) {
    return new Promise((resolve, reject) => {
        const url = new URL(SUPABASE_URL);
        const bodyStr = bodyObj ? JSON.stringify(bodyObj) : null;
        const headers = {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
        };
        if (bodyStr) headers['Content-Length'] = Buffer.byteLength(bodyStr);

        const req = https.request(
            {
                hostname: url.hostname,
                path,
                method,
                headers
            },
            (res) => {
                let raw = '';
                res.on('data', (c) => (raw += c));
                res.on('end', () => {
                    try {
                        resolve({ status: res.statusCode, data: raw ? JSON.parse(raw) : null });
                    } catch (_) {
                        resolve({ status: res.statusCode, data: null });
                    }
                });
            }
        );
        req.on('error', reject);
        req.setTimeout(4000, () => {
            req.destroy();
            reject(new Error('Supabase timeout'));
        });
        if (bodyStr) req.write(bodyStr);
        req.end();
    });
}

async function fetchUnsentFromSupabase() {
    const { data: reviews } = await supabaseRequest(
        '/rest/v1/reviews?rating=lte.3&digest_sent=eq.false&select=id,client_id,rating,comment,contact_info,created_at'
    );
    if (!Array.isArray(reviews) || reviews.length === 0) return [];

    const { data: clients } = await supabaseRequest('/rest/v1/clients?select=id,name,email');
    const clientMap = new Map((Array.isArray(clients) ? clients : []).map((c) => [c.id, c]));

    return reviews.map((r) => {
        const biz = clientMap.get(r.client_id) || {};
        return {
            id: r.id,
            businessId: r.client_id,
            businessName: biz.name || 'Estabelecimento',
            businessEmail: biz.email || GMAIL_USER,
            rating: r.rating,
            comment: r.comment,
            customerContact: r.contact_info,
            createdAt: r.created_at
        };
    });
}

exports.handler = async (event) => {
    if (event.httpMethod === 'OPTIONS') {
        return {
            statusCode: 204,
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Headers': 'Content-Type, Authorization',
                'Access-Control-Allow-Methods': 'POST, OPTIONS'
            }
        };
    }

    try {
        let items = [];
        let fromSupabase = false;

        if (event.body) {
            const payload = JSON.parse(event.body || '{}');
            if (Array.isArray(payload.complaints) && payload.complaints.length > 0) {
                items = payload.complaints;
            }
        }

        if (items.length === 0) {
            try {
                items = await fetchUnsentFromSupabase();
                fromSupabase = items.length > 0;
            } catch (_) {
                items = [];
            }
        }

        if (items.length === 0) {
            return {
                statusCode: 200,
                headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
                body: JSON.stringify({ success: true, sentCount: 0, message: 'Não existem críticas negativas pendentes para enviar.' })
            };
        }

        // Agrupar por destinatário (businessEmail)
        const groups = new Map();
        items.forEach((item) => {
            const email = (item.businessEmail || GMAIL_USER).trim().toLowerCase();
            if (!groups.has(email)) {
                groups.set(email, {
                    businessEmail: email,
                    businessName: item.businessName || 'Estabelecimento',
                    complaints: []
                });
            }
            groups.get(email).complaints.push(item);
        });

        const sentResults = [];
        for (const group of groups.values()) {
            const { subject, textBody, htmlBody } = buildDigestEmail(group);
            await sendGmailSmtp({
                to: group.businessEmail,
                subject,
                body: textBody,
                htmlBody
            });
            sentResults.push({ to: group.businessEmail, count: group.complaints.length });
        }

        if (fromSupabase) {
            const ids = items.map((i) => i.id).filter(Boolean);
            if (ids.length > 0) {
                await supabaseRequest(`/rest/v1/reviews?id=in.(${ids.join(',')})`, 'PATCH', { digest_sent: true }).catch(() => {});
            }
        }

        return {
            statusCode: 200,
            headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
            body: JSON.stringify({
                success: true,
                sentCount: items.length,
                emailsSent: sentResults.length,
                details: sentResults,
                message: `Resumo diário enviado com sucesso (${items.length} críticas em ${sentResults.length} e-mail(s)).`
            })
        };
    } catch (err) {
        console.error('[Netlify Function Daily Digest] Erro:', err);
        return {
            statusCode: 500,
            headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: err.message || 'Falha ao enviar resumo diário.' })
        };
    }
};

