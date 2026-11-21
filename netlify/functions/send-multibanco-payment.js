/**
 * Netlify Serverless Function: Gerador de Entidade e Referência Multibanco + Envio por E-mail
 * Suporta API real Ifthenpay (via IFTHENPAY_MB_KEY) ou Modo Proforma/Simulação quando sem chave configurada.
 */

const https = require('https');
const tls = require('tls');

const GMAIL_USER = 'reviewgo29@gmail.com';
const GMAIL_APP_PASS = 'cyqiutwwmnkcozsg';

function sendGmailSmtp({ to, subject, body, htmlBody }) {
    return new Promise((resolve, reject) => {
        const socket = tls.connect({
            host: 'smtp.gmail.com',
            port: 465,
            rejectUnauthorized: false
        }, () => {});

        socket.setEncoding('utf8');
        let step = 0;
        let hasResolved = false;

        socket.on('data', (data) => {
            const code = parseInt(data.substring(0, 3), 10);
            if (code >= 400 && !hasResolved) {
                hasResolved = true;
                socket.destroy();
                return reject(new Error('Erro Gmail SMTP: ' + data.trim()));
            }

            if (step === 0 && code === 220) {
                socket.write('EHLO localhost\r\n');
                step = 1;
            } else if (step === 1 && code === 250) {
                socket.write('AUTH LOGIN\r\n');
                step = 2;
            } else if (step === 2 && code === 334) {
                socket.write(Buffer.from(GMAIL_USER).toString('base64') + '\r\n');
                step = 3;
            } else if (step === 3 && code === 334) {
                socket.write(Buffer.from(GMAIL_APP_PASS).toString('base64') + '\r\n');
                step = 4;
            } else if (step === 4 && code === 235) {
                socket.write(`MAIL FROM:<${GMAIL_USER}>\r\n`);
                step = 5;
            } else if (step === 5 && code === 250) {
                socket.write(`RCPT TO:<${to}>\r\n`);
                step = 6;
            } else if (step === 6 && code === 250) {
                socket.write('DATA\r\n');
                step = 7;
            } else if (step === 7 && code === 354) {
                const altBoundary = '----=_GoReviewMB_' + Date.now();
                const messageId = `<${Date.now()}.${Math.random().toString(36).substring(2, 10)}@gmail.com>`;
                const dateHeader = new Date().toUTCString();

                let message = '';
                message += `From: "GoReview Faturação" <${GMAIL_USER}>\r\n`;
                message += `To: <${to}>\r\n`;
                message += `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=\r\n`;
                message += `Date: ${dateHeader}\r\n`;
                message += `Message-ID: ${messageId}\r\n`;
                message += `MIME-Version: 1.0\r\n`;
                message += `Content-Type: multipart/alternative; boundary="${altBoundary}"\r\n\r\n`;

                message += `--${altBoundary}\r\n`;
                message += `Content-Type: text/plain; charset="UTF-8"\r\n`;
                message += `Content-Transfer-Encoding: base64\r\n\r\n`;
                message += Buffer.from(body, 'utf-8').toString('base64').replace(/(.{76})/g, '$1\r\n') + `\r\n\r\n`;

                message += `--${altBoundary}\r\n`;
                message += `Content-Type: text/html; charset="UTF-8"\r\n`;
                message += `Content-Transfer-Encoding: base64\r\n\r\n`;
                message += Buffer.from(htmlBody, 'utf-8').toString('base64').replace(/(.{76})/g, '$1\r\n') + `\r\n\r\n`;

                message += `--${altBoundary}--\r\n.\r\n`;

                socket.write(message);
                step = 8;
            } else if (step === 8 && code === 250) {
                hasResolved = true;
                resolve({ success: true, message: `Dados Multibanco enviados com sucesso para ${to}` });
                try {
                    socket.write('QUIT\r\n');
                    socket.end();
                } catch (_) {}
            }
        });

        socket.on('error', (err) => {
            if (hasResolved || err.code === 'ECONNRESET') return;
            reject(err);
        });

        socket.setTimeout(15000, () => {
            if (!hasResolved) {
                socket.destroy();
                reject(new Error('Timeout na ligação SMTP com o Gmail.'));
            }
        });
    });
}

function generateIfthenpayReference({ mbKey, orderId, amount, description, email }) {
    return new Promise((resolve, reject) => {
        const postData = JSON.stringify({
            mbKey,
            orderId,
            amount: Number(amount).toFixed(2),
            description,
            clientEmail: email
        });

        const req = https.request(
            {
                hostname: 'api.ifthenpay.com',
                path: '/multibanco/reference/init',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(postData)
                }
            },
            (res) => {
                let raw = '';
                res.on('data', (c) => (raw += c));
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(raw);
                        if (parsed && parsed.Entity && parsed.Reference) {
                            return resolve({
                                entity: String(parsed.Entity),
                                reference: String(parsed.Reference).replace(/(\d{3})(?=\d)/g, '$1 ').trim(),
                                isSimulated: false
                            });
                        }
                        reject(new Error(parsed.Message || 'Resposta inválida da API Ifthenpay.'));
                    } catch (e) {
                        reject(e);
                    }
                });
            }
        );
        req.on('error', reject);
        req.setTimeout(8000, () => {
            req.destroy();
            reject(new Error('Timeout ao contactar API Ifthenpay.'));
        });
        req.write(postData);
        req.end();
    });
}

function generateSimulatedReference(nif) {
    const cleanNif = String(nif || '509123456').replace(/\D/g, '').padStart(9, '0');
    const prefix = cleanNif.slice(-3);
    const rand = String(Math.floor(100000 + Math.random() * 899999));
    const nineDigits = `${prefix}${rand}`.slice(0, 9);
    return {
        entity: process.env.MB_SIMULATED_ENTITY || '11604',
        reference: `${nineDigits.slice(0, 3)} ${nineDigits.slice(3, 6)} ${nineDigits.slice(6, 9)}`,
        isSimulated: true
    };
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

    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ error: 'Método não permitido.' })
        };
    }

    try {
        const payload = JSON.parse(event.body || '{}');
        const businessName = (payload.businessName || 'Estabelecimento').trim();
        const businessNif = (payload.businessNif || '').trim();
        const businessEmail = (payload.businessEmail || '').trim();
        const amount = Math.max(0.5, Number(payload.amount) || 35.0);
        const description = (payload.description || 'Subscrição Mensal GoReview').trim();
        const validityDays = Math.max(1, Number(payload.validityDays) || 5);

        if (!businessEmail) {
            return {
                statusCode: 400,
                headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
                body: JSON.stringify({ error: 'O estabelecimento não tem um e-mail associado para receber os dados de pagamento.' })
            };
        }

        const dueDate = new Date();
        dueDate.setDate(dueDate.getDate() + validityDays);
        const dueDateStr = dueDate.toLocaleDateString('pt-PT');
        const amountFormatted = `${amount.toFixed(2).replace('.', ',')} €`;
        const orderId = `GR-${businessNif || 'CLI'}-${Date.now().toString().slice(-5)}`;

        let refData;
        const mbKey = process.env.IFTHENPAY_MB_KEY || '';
        if (mbKey) {
            refData = await generateIfthenpayReference({
                mbKey,
                orderId,
                amount,
                description,
                email: businessEmail
            });
        } else {
            refData = generateSimulatedReference(businessNif);
        }

        const subject = `Dados de Pagamento Multibanco — ${businessName} (${amountFormatted})`;

        let textBody = `Exmo.(a) Gerente do ${businessName},\n\n`;
        textBody += `Enviamos os dados para pagamento por Multibanco referentes a: ${description}.\n\n`;
        textBody += `==================================================\n`;
        textBody += `ENTIDADE:    ${refData.entity}\n`;
        textBody += `REFERÊNCIA:  ${refData.reference}\n`;
        textBody += `VALOR:       ${amountFormatted}\n`;
        textBody += `DATA LIMITE: ${dueDateStr}\n`;
        textBody += `==================================================\n\n`;
        if (refData.isSimulated) {
            textBody += `[Nota: Referência gerada em modo de demonstração/proforma enquanto a chave de gateway Multibanco não está configurada.]\n\n`;
        }
        textBody += `Pode efetuar o pagamento em qualquer caixa Multibanco ou através do seu Homebanking / MB WAY (Pagamentos -> Serviços e Compras).\n\n`;
        textBody += `Com os melhores cumprimentos,\nEquipa GoReview`;

        const htmlBody = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
            <div style="background-color: #0f172a; padding: 24px; text-align: center; border-bottom: 3px solid #4f46e5;">
                <span style="display: inline-block; background-color: #e0e7ff; color: #3730a3; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 1px; padding: 4px 12px; border-radius: 9999px; margin-bottom: 8px;">💳 Pagamento Multibanco</span>
                <h1 style="color: #ffffff; font-size: 20px; font-weight: 700; margin: 0;">Referência de Pagamento GoReview</h1>
                <p style="color: #94a3b8; font-size: 13px; margin: 6px 0 0 0;">${businessName}${businessNif ? ` • NIF ${businessNif}` : ''}</p>
            </div>
            <div style="padding: 24px;">
                <p style="font-size: 14px; color: #334155; line-height: 1.6; margin-top: 0;">
                    Exmo.(a) Gerente,<br/>
                    Segue abaixo a referência Multibanco para liquidação de: <strong>${description}</strong>.
                </p>

                <div style="background-color: #f8fafc; border: 2px solid #cbd5e1; border-radius: 14px; padding: 20px; margin: 20px 0;">
                    <table style="width: 100%; border-collapse: collapse; font-size: 15px;">
                        <tr>
                            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Entidade</td>
                            <td style="padding: 8px 0; text-align: right; font-family: monospace; font-size: 18px; font-weight: 800; color: #0f172a;">${refData.entity}</td>
                        </tr>
                        <tr style="border-top: 1px solid #e2e8f0;">
                            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Referência</td>
                            <td style="padding: 8px 0; text-align: right; font-family: monospace; font-size: 18px; font-weight: 800; color: #4f46e5;">${refData.reference}</td>
                        </tr>
                        <tr style="border-top: 1px solid #e2e8f0;">
                            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Valor</td>
                            <td style="padding: 8px 0; text-align: right; font-size: 18px; font-weight: 800; color: #059669;">${amountFormatted}</td>
                        </tr>
                        <tr style="border-top: 1px solid #e2e8f0;">
                            <td style="padding: 8px 0; color: #64748b; font-weight: 600;">Data Limite</td>
                            <td style="padding: 8px 0; text-align: right; font-size: 14px; font-weight: 700; color: #334155;">${dueDateStr}</td>
                        </tr>
                    </table>
                </div>

                ${refData.isSimulated ? `
                <div style="background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 12px; margin-bottom: 16px; font-size: 12px; color: #92400e;">
                    ⚠️ <strong>Modo Demonstração:</strong> Referência gerada sem chave ativa de gateway (Ifthenpay). Configure <code>IFTHENPAY_MB_KEY</code> para referências bancárias reais.
                </div>
                ` : ''}

                <p style="font-size: 12px; color: #64748b; line-height: 1.6; margin-bottom: 0;">
                    Pode pagar numa caixa Multibanco ou na app do seu banco em <em>Pagamentos &rarr; Serviços e Compras</em>. Após a confirmação, a sua subscrição GoReview mantém-se ativa sem interrupções.
                </p>
            </div>
            <div style="background-color: #f8fafc; padding: 12px 24px; text-align: center; border-top: 1px solid #e2e8f0; font-size: 11px; color: #94a3b8;">
                GoReview — Faturação & Subscrições
            </div>
        </div>
        `;

        const smtpRes = await sendGmailSmtp({
            to: businessEmail,
            subject,
            body: textBody,
            htmlBody
        });

        return {
            statusCode: 200,
            headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
            body: JSON.stringify({
                success: true,
                entity: refData.entity,
                reference: refData.reference,
                amountFormatted,
                dueDateStr,
                recipient: businessEmail,
                isSimulated: refData.isSimulated,
                message: smtpRes.message
            })
        };
    } catch (err) {
        console.error('[Netlify Function MB] Erro:', err);
        return {
            statusCode: 500,
            headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: err.message || 'Falha ao gerar ou enviar referência Multibanco.' })
        };
    }
};
