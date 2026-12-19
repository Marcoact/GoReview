/**
 * @fileoverview Serviço de Autenticação e Controlo de Sessão do Administrador (js/services/AuthService.js)
 */

import { ENV } from '../config/env.js';
import { Logger } from '../core/Logger.js';
import { ValidatorService } from './ValidatorService.js';

/**
 * Serviço responsável por autenticar o administrador,
 * proteger contra ataques de força bruta (rate limiting) e gerir a sessão ativa.
 */
export class AuthService {
    /**
     * Verifica se existe uma sessão de administrador válida e não expirada.
     * @returns {boolean}
     */
    isAuthenticated() {
        try {
            const raw = sessionStorage.getItem(ENV.STORAGE_KEYS.ADMIN_SESSION);
            if (!raw) return false;

            const session = JSON.parse(raw);
            if (!session || !session.expiresAt || session.username !== ENV.ADMIN_AUTH.USERNAME) {
                this.logout();
                return false;
            }

            if (Date.now() > Number(session.expiresAt)) {
                Logger.warn('AuthService', 'Sessão de administrador expirada.');
                this.logout();
                return false;
            }

            return true;
        } catch (error) {
            Logger.error('AuthService', 'Erro ao validar sessão de administrador:', error);
            return false;
        }
    }

    /**
     * Verifica se o login está temporariamente bloqueado devido a excesso de tentativas falhadas.
     * @returns {number} Segundos restantes de bloqueio (0 se não estiver bloqueado).
     */
    getLockoutRemainingSeconds() {
        try {
            const raw = sessionStorage.getItem(ENV.STORAGE_KEYS.ADMIN_LOCKOUT);
            if (!raw) return 0;

            const state = JSON.parse(raw);
            if (!state.lockedUntil) return 0;

            const remainingMs = Number(state.lockedUntil) - Date.now();
            if (remainingMs <= 0) {
                sessionStorage.removeItem(ENV.STORAGE_KEYS.ADMIN_LOCKOUT);
                return 0;
            }

            return Math.ceil(remainingMs / 1000);
        } catch (_) {
            return 0;
        }
    }

    /**
     * Regista uma tentativa falhada de login e ativa o bloqueio temporário se atingir o limite.
     * @returns {{ attempts: number, lockedSeconds: number }}
     */
    #registerFailedAttempt() {
        try {
            const raw = sessionStorage.getItem(ENV.STORAGE_KEYS.ADMIN_LOCKOUT);
            const current = raw ? JSON.parse(raw) : { attempts: 0, lockedUntil: null };
            const attempts = (Number(current.attempts) || 0) + 1;

            let lockedUntil = null;
            if (attempts >= ENV.ADMIN_AUTH.MAX_ATTEMPTS) {
                lockedUntil = Date.now() + ENV.ADMIN_AUTH.LOCKOUT_MS;
                Logger.warn('AuthService', `Conta bloqueada temporariamente após ${attempts} tentativas falhadas.`);
            }

            sessionStorage.setItem(
                ENV.STORAGE_KEYS.ADMIN_LOCKOUT,
                JSON.stringify({ attempts, lockedUntil })
            );

            return {
                attempts,
                lockedSeconds: lockedUntil ? Math.ceil(ENV.ADMIN_AUTH.LOCKOUT_MS / 1000) : 0
            };
        } catch (_) {
            return { attempts: 1, lockedSeconds: 0 };
        }
    }

    /**
     * Limpa o contador de tentativas falhadas após um login com sucesso.
     * @returns {void}
     */
    #clearFailedAttempts() {
        try {
            sessionStorage.removeItem(ENV.STORAGE_KEYS.ADMIN_LOCKOUT);
        } catch (_) {
            // Ignorar
        }
    }

    /**
     * Calcula o hash SHA-256 hexadecimal de uma string (Web Crypto API com fallback para contextos HTTP locais).
     * @param {string} text - Texto de entrada.
     * @returns {Promise<string>} Hash SHA-256 em hexadecimal.
     */
    async #sha256Hex(text) {
        if (window.crypto && window.crypto.subtle) {
            const encoder = new TextEncoder();
            const data = encoder.encode(text);
            const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
        }

        // Fallback SHA-256 em JavaScript puro para contextos HTTP locais sem Web Crypto API (sem palavra-passe em texto limpo)
        return AuthService.#sha256PureJs(text);
    }

    /**
     * Implementação compacta de SHA-256 em JS puro (FIPS 180-4) para fallback sem `crypto.subtle`.
     * @param {string} ascii
     * @returns {string}
     */
    static #sha256PureJs(ascii) {
        const rightRotate = (v, a) => (v >>> a) | (v << (32 - a));
        const mathPow = Math.pow;
        const maxWord = mathPow(2, 32);
        let result = '';
        const words = [];
        const utf8 = unescape(encodeURIComponent(ascii));
        const bitLength = utf8.length * 8;
        const hash = [];
        const k = [];
        let primeCounter = 0;
        const isComposite = {};

        for (let candidate = 2; primeCounter < 64; candidate += 1) {
            if (!isComposite[candidate]) {
                for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
                hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
                k[primeCounter] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
                primeCounter += 1;
            }
        }

        const padded = utf8 + '\x80';
        let paddedStr = padded;
        while ((paddedStr.length % 64) - 56) paddedStr += '\x00';
        for (let i = 0; i < paddedStr.length; i += 1) {
            const j = paddedStr.charCodeAt(i);
            words[i >> 2] |= j << (((3 - i) % 4) * 8);
        }
        words[words.length] = (bitLength / maxWord) | 0;
        words[words.length] = bitLength;

        for (let j = 0; j < words.length;) {
            const w = words.slice(j, (j += 16));
            const oldHash = hash.slice(0);
            for (let i = 0; i < 64; i += 1) {
                const w15 = w[i - 15];
                const w2 = w[i - 2];
                const a = hash[0];
                const e = hash[4];
                const temp1 =
                    hash[7] +
                    (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
                    ((e & hash[5]) ^ (~e & hash[6])) +
                    k[i] +
                    (w[i] =
                        i < 16
                            ? w[i]
                            : (w[i - 16] +
                                  (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                                  w[i - 7] +
                                  (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
                              0);
                const temp2 =
                    (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
                    ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
                hash.unshift((temp1 + temp2) | 0);
                hash[4] = (hash[4] + temp1) | 0;
            }
            for (let i = 0; i < 8; i += 1) hash[i] = (hash[i] + oldHash[i]) | 0;
        }

        for (let i = 0; i < 8; i += 1) {
            for (let j = 3; j + 1; j -= 1) {
                const b = (hash[i] >> (j * 8)) & 255;
                result += (b < 16 ? '0' : '') + b.toString(16);
            }
        }
        return result;
    }

    /**
     * Autentica o utilizador com nome de utilizador e palavra-passe.
     * @param {string} username - Nome de utilizador inserido.
     * @param {string} password - Palavra-passe inserida.
     * @returns {Promise<{ success: boolean, error: string|null }>}
     */
    async login(username, password) {
        const lockSeconds = this.getLockoutRemainingSeconds();
        if (lockSeconds > 0) {
            return {
                success: false,
                error: `Demasiadas tentativas falhadas. Aguarde ${lockSeconds} segundos antes de tentar novamente.`
            };
        }

        const cleanUser = ValidatorService.sanitizeText(username, 60);
        const rawPassword = String(password ?? '');

        if (!cleanUser || !rawPassword) {
            return {
                success: false,
                error: 'Por favor, preencha o utilizador e a palavra-passe.'
            };
        }

        const passwordHash = await this.#sha256Hex(rawPassword);
        const isUserValid = cleanUser === ENV.ADMIN_AUTH.USERNAME;
        const isPasswordValid = passwordHash === ENV.ADMIN_AUTH.PASSWORD_HASH_SHA256;

        if (!isUserValid || !isPasswordValid) {
            const { attempts, lockedSeconds } = this.#registerFailedAttempt();
            Logger.warn('AuthService', `Tentativa de login inválida para o utilizador "${cleanUser}" (${attempts}/${ENV.ADMIN_AUTH.MAX_ATTEMPTS}).`);

            if (lockedSeconds > 0) {
                return {
                    success: false,
                    error: `Limite de tentativas excedido. Acesso bloqueado por ${lockedSeconds} segundos.`
                };
            }

            const remaining = Math.max(0, ENV.ADMIN_AUTH.MAX_ATTEMPTS - attempts);
            return {
                success: false,
                error: `Credenciais inválidas. Verifique o utilizador e a palavra-passe (${remaining} tentativa(s) restante(s)).`
            };
        }

        this.#clearFailedAttempts();

        const sessionPayload = {
            username: ENV.ADMIN_AUTH.USERNAME,
            authenticatedAt: new Date().toISOString(),
            expiresAt: Date.now() + ENV.ADMIN_AUTH.SESSION_TTL_MS
        };

        try {
            sessionStorage.setItem(ENV.STORAGE_KEYS.ADMIN_SESSION, JSON.stringify(sessionPayload));
        } catch (error) {
            Logger.error('AuthService', 'Não foi possível guardar a sessão no sessionStorage.', error);
        }

        Logger.info('AuthService', 'Administrador autenticado com sucesso.');
        return { success: true, error: null };
    }

    /**
     * Termina a sessão atual de administrador.
     * @returns {void}
     */
    logout() {
        try {
            sessionStorage.removeItem(ENV.STORAGE_KEYS.ADMIN_SESSION);
            Logger.info('AuthService', 'Sessão de administrador terminada.');
        } catch (_) {
            // Ignorar
        }
    }
}

