/**
 * @fileoverview Módulo SMTP Partilhado (Zero Dependências) para Netlify Functions e server.js
 * Lê credenciais a partir de variáveis de ambiente (GMAIL_USER / GMAIL_APP_PASS).
 */

const tls = require('tls');

const GMAIL_USER = process.env.GMAIL_USER || 'reviewgo29@gmail.com';
const GMAIL_APP_PASS = process.env.GMAIL_APP_PASS || 'cyqiutwwmnkcozsg';

/**
 * Envia um e-mail via Gmail SMTP sobre TLS (porta 465).
 * Suporta texto simples, HTML (multipart/alternative) e anexo PDF em base64 (multipart/mixed).
 * @param {Object} options
 * @param {string} options.to
 * @param {string} options.subject
 * @param {string} options.body
 * @param {string|null} [options.htmlBody=null]
 * @param {string|null} [options.pdfBase64=null]
 * @param {string|null} [options.pdfFilename=null]
 * @param {string} [options.fromName='GoReview']
 * @returns {Promise<{ success: boolean, message: string }>}
 */
function sendGmailSmtp({
    to,
    subject,
    body,
    htmlBody = null,
    pdfBase64 = null,
    pdfFilename = null,
    fromName = 'GoReview'
}) {
    return new Promise((resolve, reject) => {
        const socket = tls.connect(
            {
                host: 'smtp.gmail.com',
                port: 465,
                rejectUnauthorized: false
            },
            () => {}
        );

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
                const boundary = '----=_GoReviewMixed_' + Date.now();
                const altBoundary = '----=_GoReviewAlt_' + Date.now();
                const messageId = `<${Date.now()}.${Math.random().toString(36).substring(2, 10)}@gmail.com>`;
                const dateHeader = new Date().toUTCString();
                const encodedFromName = `=?UTF-8?B?${Buffer.from(fromName, 'utf-8').toString('base64')}?=`;

                let message = '';
                message += `From: ${encodedFromName} <${GMAIL_USER}>\r\n`;
                message += `To: <${to}>\r\n`;
                message += `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf-8').toString('base64')}?=\r\n`;
                message += `Date: ${dateHeader}\r\n`;
                message += `Message-ID: ${messageId}\r\n`;
                message += `MIME-Version: 1.0\r\n`;

                if (pdfBase64 && pdfFilename) {
                    message += `Content-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n`;
                    message += `--${boundary}\r\n`;
                    if (htmlBody) {
                        message += `Content-Type: multipart/alternative; boundary="${altBoundary}"\r\n\r\n`;
                        message += `--${altBoundary}\r\n`;
                        message += `Content-Type: text/plain; charset="UTF-8"\r\n`;
                        message += `Content-Transfer-Encoding: base64\r\n\r\n`;
                        message += Buffer.from(body, 'utf-8').toString('base64').replace(/(.{76})/g, '$1\r\n') + `\r\n\r\n`;
                        message += `--${altBoundary}\r\n`;
                        message += `Content-Type: text/html; charset="UTF-8"\r\n`;
                        message += `Content-Transfer-Encoding: base64\r\n\r\n`;
                        message += Buffer.from(htmlBody, 'utf-8').toString('base64').replace(/(.{76})/g, '$1\r\n') + `\r\n\r\n`;
                        message += `--${altBoundary}--\r\n\r\n`;
                    } else {
                        message += `Content-Type: text/plain; charset="UTF-8"\r\n`;
                        message += `Content-Transfer-Encoding: base64\r\n\r\n`;
                        message += Buffer.from(body, 'utf-8').toString('base64').replace(/(.{76})/g, '$1\r\n') + `\r\n\r\n`;
                    }

                    message += `--${boundary}\r\n`;
                    message += `Content-Type: application/pdf; name="${pdfFilename}"\r\n`;
                    message += `Content-Description: ${pdfFilename}\r\n`;
                    message += `Content-Disposition: attachment; filename="${pdfFilename}"\r\n`;
                    message += `Content-Transfer-Encoding: base64\r\n\r\n`;
                    message += pdfBase64.replace(/(.{76})/g, '$1\r\n') + `\r\n\r\n`;
                    message += `--${boundary}--\r\n.\r\n`;
                } else if (htmlBody) {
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
                } else {
                    message += `Content-Type: text/plain; charset="UTF-8"\r\n`;
                    message += `Content-Transfer-Encoding: base64\r\n\r\n`;
                    message += Buffer.from(body, 'utf-8').toString('base64').replace(/(.{76})/g, '$1\r\n') + `\r\n.\r\n`;
                }

                socket.write(message);
                step = 8;
            } else if (step === 8 && code === 250) {
                hasResolved = true;
                resolve({ success: true, message: `E-mail enviado com sucesso para ${to}` });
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

module.exports = {
    GMAIL_USER,
    sendGmailSmtp
};
